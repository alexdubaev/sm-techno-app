'use client';

// Шторки действий по КП: отметка отправки (с перезвоном), перезвон (назначить, перенести, завершить), согласие
// клиента и закрытие. Одни и те же шторки открываются из очереди «Требует действия» и из карточки КП.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react';

import { CrmSheet } from '@/components/crm/crm-sheet';
import { moscowInputToUtc, utcToMoscowInput } from '@/components/crm/mobile/mobile-crm-utils';
import { REMINDER_PRESETS, reminderPresetDueAt } from '@/components/crm/reminder-presets';
import { AcceptanceSheet } from '@/components/offers/acceptance-sheet';
import { CLOSE_REASON_LABELS, closeReasonsFor, formatMoscowDateTime } from '@/components/offers/offer-status';
import { requestErrorMessage, requestUi } from '@/components/requests/request-api';
import { operationKey } from '@/components/supply/request-chat';
import {
  closeCommercialOffer, completeOfferCallback, fetchCommercialOfferDetails, fetchOfferCallbackAssignees,
  markCommercialOfferSent, scheduleOfferCallback,
} from '@/lib/api';
import type {
  CloseReason, CommercialOffer, CommercialOfferDetails, CommercialOfferLine, OfferAcceptanceState, OfferCallback,
  OfferCallbackAssignee, OfferStage,
} from '@/lib/types';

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
  // Перезвон по КП необязателен: пресет или своё время (МСК). Пусто — КП только отмечается отправленным.
  const [due, setDue] = useState('');
  // Ключ перезвона живёт, пока шторка открыта: повтор после обрыва не создаст второй перезвон.
  const [key] = useState(() => operationKey('cb-'));
  const [marked, setMarked] = useState<CommercialOfferDetails | null>(null);
  const { busy, error, setError, run } = useGuardedAction();
  const dueDate = due ? new Date(moscowInputToUtc(due)) : null;

  async function submit() {
    if (dueDate && (Number.isNaN(dueDate.getTime()) || dueDate.getTime() <= Date.now())) {
      setError('Время перезвона уже прошло. Выберите время позже.');
      return;
    }
    await run(async () => {
      const details = marked ?? await markCommercialOfferSent(offerId, { sentTo: sentTo.trim(), notes: '' }, companyId);
      if (!marked) setMarked(details);
      if (!dueDate) {
        onDone(details);
        onClose();
        return;
      }
      try {
        await scheduleOfferCallback(offerId, { dueAt: moscowInputToUtc(due), operationKey: key }, companyId);
      } catch (failure) {
        // Отметка уже сохранена и не откатывается: обновляем список и просим повторить только перезвон.
        onDone(details);
        throw new Error(`КП отмечено отправленным, но перезвон не назначен: ${requestErrorMessage(failure)}`);
      }
      onDone(details);
      onClose();
    });
  }

  const retryOnly = marked !== null;
  return <ActionSheet open={open} onClose={onClose} title="Отметить отправку" busy={busy} error={error}
    submitLabel={retryOnly ? 'Назначить перезвон' : 'Отметить отправленным'} onSubmit={() => void submit()}>
    <p className="text-sm">КП {offerNumber} будет отмечено как отправленное клиенту. Приложение само ничего не отправляет.</p>
    {!retryOnly && <label className="grid gap-1 text-sm font-medium">Кому (необязательно)
      <input className={requestUi.field} value={sentTo} maxLength={200} disabled={busy}
        onChange={(event) => setSentTo(event.target.value)} />
    </label>}
    <div className="grid gap-2">
      <span className="text-sm font-medium">Когда перезвонить (необязательно)</span>
      <PresetChips value={due} disabled={busy} legend="Быстрый выбор времени перезвона"
        onChange={(value) => { setError(''); setDue(value); }} />
      <label className="grid gap-1 text-sm font-medium">Своё время (МСК)
        <input type="datetime-local" className={requestUi.field} value={due} disabled={busy}
          onChange={(event) => { setError(''); setDue(event.target.value); }} />
      </label>
    </div>
  </ActionSheet>;
}

// ---- Перезвон: назначить и перенести ----

/** Пресеты перезвона (общий модуль B1) в виде значений datetime-local по Москве; прошедшие не предлагаются. */
function presetChoices(now: Date = new Date()) {
  return REMINDER_PRESETS
    .map((preset) => ({ key: preset.key, label: preset.label, due: reminderPresetDueAt(preset.key, now) }))
    .filter((preset) => new Date(preset.due).getTime() > now.getTime())
    .map((preset) => ({ key: preset.key, label: preset.label, value: utcToMoscowInput(preset.due) }));
}

function PresetChips({ value, onChange, disabled, legend = 'Быстрый выбор времени' }: {
  value: string; onChange: (value: string) => void; disabled: boolean; legend?: string;
}) {
  return <fieldset className="flex flex-wrap gap-2" disabled={disabled}>
    <legend className="sr-only">{legend}</legend>
    {presetChoices().map((preset) => <button key={preset.key} type="button" className={chip}
      aria-pressed={value === preset.value} onClick={() => onChange(value === preset.value ? '' : preset.value)}>
      {preset.label}
    </button>)}
  </fieldset>;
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
    <PresetChips value={due} disabled={busy} onChange={(value) => { setError(''); setDue(value); }} />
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

export type NextStep = 'callback' | 'accept' | 'close';

type CompleteProps = SheetBase & {
  callback: OfferCallback;
  /** Если передано, показывается второе действие «Перенести». */
  onReschedule?: () => void;
  onDone: (callback: OfferCallback) => void;
  /** Следующий шаг после «Выполнено»: родитель открывает нужную шторку. Без него шторка просто закрывается. */
  onNext?: (step: NextStep) => void;
};

export function CompleteCallbackSheet(props: CompleteProps) {
  return props.open ? <CompleteBody {...props} /> : null;
}

function CompleteBody({ open, onClose, offerId, offerNumber, companyId, callback, onReschedule, onDone, onNext }: CompleteProps) {
  const [result, setResult] = useState('');
  const [finished, setFinished] = useState(false);
  const { busy, error, setError, run } = useGuardedAction();
  if (finished && onNext) {
    const next = `${requestUi.button} w-full justify-center`;
    return <CrmSheet open={open} onClose={onClose} title="Что дальше?">
      <div className="grid gap-2">
        <p className="text-sm">Перезвон по КП {offerNumber} выполнен. Выберите следующий шаг.</p>
        <button type="button" className={`${requestUi.primary} w-full`} onClick={() => onNext('callback')}>Поставить следующий перезвон</button>
        <button type="button" className={next} onClick={() => onNext('accept')}>Клиент согласился</button>
        <button type="button" className={next} onClick={() => onNext('close')}>Закрыть КП</button>
        <button type="button" className={next} onClick={onClose}>Позже</button>
      </div>
    </CrmSheet>;
  }
  return <ActionSheet open={open} onClose={onClose} title="Перезвон" busy={busy} error={error}
    submitLabel="Выполнено" submitDisabled={!result.trim()}
    onSubmit={() => void run(async () => {
      const done = await completeOfferCallback(offerId, { result: result.trim(), expectedUpdatedAt: callback.updatedAt }, companyId);
      onDone(done.callback);
      if (onNext) setFinished(true);
      else onClose();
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

// ---- Клиент согласился (строки КП подгружаются при открытии) ----

type AcceptProps = SheetBase & { onDone: (state: OfferAcceptanceState) => void };

export function AcceptOfferSheet(props: AcceptProps) {
  return props.open ? <AcceptBody {...props} /> : null;
}

function AcceptBody({ open, onClose, offerId, offerNumber, companyId, onDone }: AcceptProps) {
  const [lines, setLines] = useState<CommercialOfferLine[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fetchCommercialOfferDetails(offerId).then(
      (details) => { if (!cancelled) { setLines(details.lines); setError(''); } },
      (failure: unknown) => { if (!cancelled) setError(requestErrorMessage(failure)); },
    );
    return () => { cancelled = true; };
  }, [offerId, attempt]);
  if (lines) {
    return <AcceptanceSheet open={open} onClose={onClose} offerId={offerId} offerNumber={offerNumber} lines={lines}
      companyId={companyId} onDone={onDone} />;
  }
  return <CrmSheet open={open} onClose={onClose} title="Клиент согласился">
    {error
      ? <div className="grid gap-2">
        <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text)]">{error}</p>
        <button type="button" className={requestUi.button} onClick={() => { setError(''); setAttempt((value) => value + 1); }}>Повторить</button>
      </div>
      : <output className="text-sm">Загружаем строки КП…</output>}
  </CrmSheet>;
}

// ---- Закрыть КП ----

type CloseProps = SheetBase & {
  /** Стадия КП: «Выиграно / счёт выставлен» предлагается только у согласованного. */
  stage?: OfferStage;
  onDone: (result: { offer: CommercialOffer }) => void;
};

export function CloseOfferSheet(props: CloseProps) {
  return props.open ? <CloseBody {...props} /> : null;
}

function CloseBody({ open, onClose, offerId, offerNumber, companyId, stage, onDone }: CloseProps) {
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
      {closeReasonsFor(stage).map((value) => <button key={value} type="button" className={chip} aria-pressed={reason === value}
        onClick={() => { setError(''); setReason(value); }}>{CLOSE_REASON_LABELS[value]}</button>)}
    </fieldset>
    <label className="grid gap-1 text-sm font-medium">Комментарий (необязательно)
      <textarea className={requestUi.field} rows={3} maxLength={500} value={note} disabled={busy}
        onChange={(event) => setNote(event.target.value)} />
    </label>
  </ActionSheet>;
}
