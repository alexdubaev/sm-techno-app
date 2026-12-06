'use client';

// Шторки действий по КП: отметка отправки, перезвон (назначить, перенести, завершить) и закрытие.
// Одни и те же шторки открываются из очереди «Требует действия» и из карточки КП.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react';

import { CrmSheet } from '@/components/crm/crm-sheet';
import { moscowInputToUtc, utcToMoscowInput } from '@/components/crm/mobile/mobile-crm-utils';
import { CLOSE_REASON_LABELS, CLOSE_REASONS, formatMoscowDateTime } from '@/components/offers/offer-status';
import { requestErrorMessage, requestUi } from '@/components/requests/request-api';
import { operationKey } from '@/components/supply/request-chat';
import {
  closeCommercialOffer, completeOfferCallback, fetchOfferCallbackAssignees, markCommercialOfferSent, scheduleOfferCallback,
} from '@/lib/api';
import type { CloseReason, CommercialOffer, CommercialOfferDetails, OfferCallback, OfferCallbackAssignee } from '@/lib/types';

type SheetBase = {
  open: boolean;
  onClose: () => void;
  offerId: number;
  offerNumber: string;
  companyId?: string;
};

const chip = `crm-control inline-flex min-h-11 items-center px-3 text-sm font-semibold
  aria-pressed:border-transparent! aria-pressed:[background:var(--crm-nav-background)]! aria-pressed:text-white`;

/** Один запрос за раз: повторное нажатие, пока идёт запрос, ничего не отправляет. */
function useGuardedAction() {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(async (action: () => Promise<void>) => {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (failure) {
      setError(requestErrorMessage(failure));
      return false;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

function ActionSheet({ open, onClose, title, busy, error, submitLabel, submitDisabled, onSubmit, children }: {
  open: boolean; onClose: () => void; title: string; busy: boolean; error: string; submitLabel: string;
  submitDisabled?: boolean; onSubmit: () => void; children: ReactNode;
}) {
  const formId = useId();
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit();
  }
  return <CrmSheet open={open} onClose={() => { if (!busy) onClose(); }} title={title} closeDisabled={busy}
    footer={<button type="submit" form={formId} className={`${requestUi.primary} w-full`} disabled={busy || submitDisabled}>
      {busy ? 'Сохраняем…' : submitLabel}
    </button>}>
    <form id={formId} className="grid gap-3" onSubmit={submit}>
      {children}
      {error && <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text)]">{error}</p>}
    </form>
  </CrmSheet>;
}

// ---- Отметка отправки ----

type MarkSentProps = SheetBase & { onDone: (details: CommercialOfferDetails) => void };

/** Шторки монтируют содержимое только в открытом виде: каждое открытие начинается с чистой формы. */
export function MarkSentSheet(props: MarkSentProps) {
  return props.open ? <MarkSentBody {...props} /> : null;
}

function MarkSentBody({ open, onClose, offerId, offerNumber, companyId, onDone }: MarkSentProps) {
  const [sentTo, setSentTo] = useState('');
  const { busy, error, run } = useGuardedAction();
  return <ActionSheet open={open} onClose={onClose} title="Отметить отправку" busy={busy} error={error}
    submitLabel="Отметить отправленным"
    onSubmit={() => void run(async () => {
      const details = await markCommercialOfferSent(offerId, { sentTo: sentTo.trim(), notes: '' }, companyId);
      onDone(details);
      onClose();
    })}>
    <p className="text-sm">КП {offerNumber} будет отмечено как отправленное клиенту. Приложение само ничего не отправляет.</p>
    <label className="grid gap-1 text-sm font-medium">Кому (необязательно)
      <input className={requestUi.field} value={sentTo} maxLength={200} disabled={busy}
        onChange={(event) => setSentTo(event.target.value)} />
    </label>
  </ActionSheet>;
}

// ---- Перезвон: назначить и перенести ----

const pad = (value: number) => String(value).padStart(2, '0');

/** «Сегодняшняя» дата по Москве плюс дни, в формате datetime-local («2026-12-08T10:00»). */
function moscowDayAt(now: Date, days: number, hour: number) {
  const [date] = utcToMoscowInput(now.toISOString()).split('T');
  const [year, month, day] = date.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(hour)}:00`;
}

export function callbackPresets(now: Date = new Date()) {
  return [
    { key: 'hour', label: 'Через 1 час', value: utcToMoscowInput(new Date(now.getTime() + 3_600_000).toISOString()) },
    { key: 'tomorrow', label: 'Завтра в 10:00', value: moscowDayAt(now, 1, 10) },
    { key: 'three', label: 'Через 3 дня в 10:00', value: moscowDayAt(now, 3, 10) },
  ];
}

type CallbackProps = SheetBase & {
  /** Активный перезвон: тогда шторка переносит его. */
  current?: OfferCallback | null;
  /** Выбор исполнителя (только администратору): список берётся из GET …/callback-assignees — те, кто видит КП. */
  chooseAssignee?: boolean;
  onDone: (callback: OfferCallback) => void;
};

export function CallbackSheet(props: CallbackProps) {
  return props.open ? <CallbackBody {...props} /> : null;
}

/** Исполнители перезвона по КП для администратора; null — ещё грузятся. */
function useCallbackAssignees(offerId: number, companyId: string | undefined, enabled: boolean) {
  const [assignees, setAssignees] = useState<OfferCallbackAssignee[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetchOfferCallbackAssignees(offerId, companyId).then(
      (result) => { if (!cancelled) setAssignees(result.assignees); },
      (failure: unknown) => { if (!cancelled) { setAssignees([]); setError(requestErrorMessage(failure)); } },
    );
    return () => { cancelled = true; };
  }, [offerId, companyId, enabled]);
  return { assignees, error };
}

function CallbackBody({ open, onClose, offerId, offerNumber, companyId, current, chooseAssignee, onDone }: CallbackProps) {
  const [due, setDue] = useState(() => (current ? utcToMoscowInput(current.dueAt) : ''));
  // Пусто — исполнитель не выбирается: при переносе остаётся прежний, при назначении — автор КП.
  const [assignee, setAssignee] = useState('');
  const { assignees, error: assigneesError } = useCallbackAssignees(offerId, companyId, Boolean(chooseAssignee));
  // Ключ операции живёт, пока шторка открыта: повтор после обрыва не создаст второй перезвон.
  const [key] = useState(() => operationKey('cb-'));
  const { busy, error, setError, run } = useGuardedAction();
  const presets = callbackPresets();
  const dueDate = due ? new Date(moscowInputToUtc(due)) : null;
  const invalid = !dueDate || Number.isNaN(dueDate.getTime());
  const title = current ? 'Перенести перезвон' : 'Назначить перезвон';

  function submit() {
    if (invalid) { setError('Укажите дату и время перезвона.'); return; }
    if (dueDate.getTime() <= Date.now()) { setError('Время перезвона уже прошло. Выберите время позже.'); return; }
    void run(async () => {
      const { callback } = await scheduleOfferCallback(offerId, {
        dueAt: moscowInputToUtc(due), ...(assignee ? { assigneeId: Number(assignee) } : {}), operationKey: key,
      }, companyId);
      onDone(callback);
      onClose();
    });
  }

  return <ActionSheet open={open} onClose={onClose} title={title} busy={busy} error={error}
    submitLabel={current ? 'Сохранить перенос' : 'Назначить перезвон'} submitDisabled={!due} onSubmit={submit}>
    <p className="text-sm">КП {offerNumber}{current ? `. Сейчас: ${formatMoscowDateTime(current.dueAt)} (МСК)` : ''}</p>
    <fieldset className="flex flex-wrap gap-2" disabled={busy}>
      <legend className="sr-only">Быстрый выбор времени</legend>
      {presets.map((preset) => <button key={preset.key} type="button" className={chip} aria-pressed={due === preset.value}
        onClick={() => { setError(''); setDue(preset.value); }}>{preset.label}</button>)}
    </fieldset>
    <label className="grid gap-1 text-sm font-medium">Дата и время (МСК)
      <input type="datetime-local" className={requestUi.field} value={due} disabled={busy}
        onChange={(event) => { setError(''); setDue(event.target.value); }} />
    </label>
    {chooseAssignee && <label className="grid gap-1 text-sm font-medium">Исполнитель
      <select className={requestUi.field} value={assignee} disabled={busy || assignees === null}
        onChange={(event) => setAssignee(event.target.value)}>
        <option value="">{assignees === null ? 'Загрузка…' : current ? `Не менять (${current.assigneeName || 'исполнитель'})` : 'Автор КП'}</option>
        {(assignees ?? []).map((person) => <option key={person.user_id} value={person.user_id}>{person.name}</option>)}
      </select>
      {assigneesError && <span className="text-xs text-[var(--crm-overdue-text)]">{assigneesError}</span>}
    </label>}
  </ActionSheet>;
}

// ---- Перезвон: завершить с результатом ----

type CompleteProps = SheetBase & {
  callback: OfferCallback;
  /** Если передано, показывается второе действие «Перенести». */
  onReschedule?: () => void;
  onDone: (callback: OfferCallback) => void;
};

export function CompleteCallbackSheet(props: CompleteProps) {
  return props.open ? <CompleteBody {...props} /> : null;
}

function CompleteBody({ open, onClose, offerId, offerNumber, companyId, callback, onReschedule, onDone }: CompleteProps) {
  const [result, setResult] = useState('');
  const { busy, error, setError, run } = useGuardedAction();
  return <ActionSheet open={open} onClose={onClose} title="Перезвон" busy={busy} error={error}
    submitLabel="Выполнено" submitDisabled={!result.trim()}
    onSubmit={() => void run(async () => {
      const done = await completeOfferCallback(offerId, { result: result.trim(), expectedUpdatedAt: callback.updatedAt }, companyId);
      onDone(done.callback);
      onClose();
    })}>
    <p className="text-sm">КП {offerNumber}. Срок: {formatMoscowDateTime(callback.dueAt)} (МСК)</p>
    <label className="grid gap-1 text-sm font-medium">Результат звонка
      <textarea className={requestUi.field} rows={4} maxLength={500} required value={result} disabled={busy}
        onChange={(event) => { setError(''); setResult(event.target.value); }} />
    </label>
    {onReschedule && <button type="button" className={`${requestUi.button} w-full`} disabled={busy} onClick={onReschedule}>
      Перенести
    </button>}
  </ActionSheet>;
}

// ---- Закрыть КП ----

type CloseProps = SheetBase & { onDone: (result: { offer: CommercialOffer }) => void };

export function CloseOfferSheet(props: CloseProps) {
  return props.open ? <CloseBody {...props} /> : null;
}

function CloseBody({ open, onClose, offerId, offerNumber, companyId, onDone }: CloseProps) {
  const [reason, setReason] = useState<CloseReason | ''>('');
  const [note, setNote] = useState('');
  const { busy, error, setError, run } = useGuardedAction();
  return <ActionSheet open={open} onClose={onClose} title="Закрыть КП" busy={busy} error={error}
    submitLabel="Закрыть КП" submitDisabled={!reason}
    onSubmit={() => {
      if (!reason) { setError('Выберите причину.'); return; }
      void run(async () => {
        const result = await closeCommercialOffer(offerId, { reason, note: note.trim() }, companyId);
        onDone(result);
        onClose();
      });
    }}>
    <p className="text-sm">КП {offerNumber}. Закрытое КП уходит из очереди, активный перезвон по нему отменяется.</p>
    <fieldset className="flex flex-wrap gap-2" disabled={busy}>
      <legend className="mb-1 text-sm font-medium">Причина</legend>
      {CLOSE_REASONS.map((value) => <button key={value} type="button" className={chip} aria-pressed={reason === value}
        onClick={() => { setError(''); setReason(value); }}>{CLOSE_REASON_LABELS[value]}</button>)}
    </fieldset>
    <label className="grid gap-1 text-sm font-medium">Комментарий (необязательно)
      <textarea className={requestUi.field} rows={3} maxLength={500} value={note} disabled={busy}
        onChange={(event) => setNote(event.target.value)} />
    </label>
  </ActionSheet>;
}
