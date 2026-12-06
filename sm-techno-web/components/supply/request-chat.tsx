'use client';

import {
  createContext, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type SubmitEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Camera, MoreHorizontal, Paperclip, Send } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { CrmSheet } from '@/components/crm/crm-sheet';
import type { RequestLines } from '@/components/requests/request-lines-api';
import { DueBadge, RequestStatusChip } from '@/components/requests/request-status-chip';
import { dueView, managerStatus, supplyStatus } from '@/components/requests/request-status';
import { useRequestData } from '@/components/requests/use-request-data';
import { ApiRequestError, downloadApiFile } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';
import {
  lookupRequestOperation, markObservedRequest, readObservedRequest, supplyDate, supplyRequest, type ChatMessage, type Scope, type Thread,
} from './supply-api';

import { MobileChatAttachment, MobileFileList, MobileSupplySummary, SupplyAnswerCard } from './mobile-request-chat';
import {
  clearRequestDraft, emptyRequestDraft, matchesRequestAttempt, readRequestDraft, requestDraftKey, requestDraftSession,
  writeRequestDraft, type RequestAttempt, type RequestDraft,
} from './request-drafts';
import { buildLineQuotes, quotesSignature, SupplyLineQuotes } from './supply-line-quotes';
import { useVisibleRequestCursor } from './use-visible-request-cursor';

function isAccessLost(issue: unknown) {
  return issue instanceof ApiRequestError && [401, 403, 404].includes(issue.status);
}

type Mode = 'handoff' | 'messages' | 'answer';
const PAGE_SIZE = 50;
const MODE_LABELS = {
  handoff: 'Отправить в снабжение',
  messages: 'Отправить сообщение',
  answer: 'Отправить менеджеру',
};
const FIELD = 'crm-field min-h-11 w-full rounded-[var(--app-control-radius)] border px-3 py-2 text-sm';
const PRIMARY = 'app-action-button app-action-button--wrap min-h-11 px-3 py-2';
const BUTTON = `${PRIMARY} app-action-button--secondary`;
const ICON_BUTTON = 'crm-control grid size-11 shrink-0 place-items-center';
const MENU_ITEM = 'crm-control flex min-h-11 w-full items-center px-3 text-left text-sm font-semibold';
// Выбранный пресет: как у чипов шапки заявок (`!` перекрывает оформление .crm-control).
const PRESSED = 'aria-pressed:border-transparent! aria-pressed:[background:var(--crm-nav-background)]! aria-pressed:text-white';
const CHIP = `crm-control inline-flex min-h-11 items-center px-3 text-sm font-semibold ${PRESSED}`;
const FILE_TYPES = '.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.pdf,.doc,.docx,.odt,.xls,.xlsx,.ods,.csv,.txt';
const BYTE_LIMIT = 1024 * 1024;
const HOUR = 3_600_000;

// ---- Срок ответа: пресеты и запрет прошедшего времени ----

export type DuePreset = 'none' | '2h' | 'today18' | 'tomorrow12' | 'custom';
/** value — локальное время в формате datetime-local («2026-12-05T12:00»); пустое — без срока. */
export type DueChoice = { preset: DuePreset; value: string };
export const noDue: DueChoice = { preset: 'none', value: '' };
type FixedPreset = Exclude<DuePreset, 'none' | 'custom'>;

const two = (value: number) => String(value).padStart(2, '0');

export function localInputValue(date: Date) {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** «Через 2 ч», «Сегодня до 18:00» (пока 18:00 не наступило), «Завтра до 12:00». «Свой срок» — отдельная кнопка. */
export function duePresets(now: Date = new Date()): { key: FixedPreset; label: string; value: string }[] {
  const presets: { key: FixedPreset; label: string; value: string }[] = [
    { key: '2h', label: 'Через 2 ч', value: localInputValue(new Date(now.getTime() + 2 * HOUR)) },
  ];
  const evening = new Date(now);
  evening.setHours(18, 0, 0, 0);
  if (evening > now) presets.push({ key: 'today18', label: 'Сегодня до 18:00', value: localInputValue(evening) });
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(12, 0, 0, 0);
  presets.push({ key: 'tomorrow12', label: 'Завтра до 12:00', value: localInputValue(tomorrow) });
  return presets;
}

/** Ошибка выбранного срока или пустая строка. Прошедшее время отклоняет и сервер (422). */
export function dueError(value: string, now: Date = new Date()) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Укажите дату и время ответа.';
  return date <= now ? 'Срок ответа уже прошёл. Выберите время позже.' : '';
}

export function DuePicker({ value, onChange, legend, optional = false, disabled = false }: {
  value: DueChoice; onChange: (value: DueChoice) => void; legend: string; optional?: boolean; disabled?: boolean;
}) {
  const presets = duePresets();
  const chosen = value.value && value.preset !== 'custom' ? new Date(value.value) : null;
  return <fieldset className="grid min-w-0 gap-2" disabled={disabled}>
    <legend className="mb-1 text-sm font-medium">{legend}</legend>
    <div className="flex flex-wrap gap-2">
      {optional && <button type="button" className={CHIP} aria-pressed={value.preset === 'none'} onClick={() => onChange(noDue)}>Без срока</button>}
      {presets.map((preset) => <button key={preset.key} type="button" className={CHIP} aria-pressed={value.preset === preset.key}
        onClick={() => onChange({ preset: preset.key, value: preset.value })}>{preset.label}</button>)}
      <button type="button" className={CHIP} aria-pressed={value.preset === 'custom'}
        onClick={() => onChange({ preset: 'custom', value: value.value })}>Свой срок</button>
    </div>
    {value.preset === 'custom' && <label className="grid max-w-xs gap-1 text-sm font-medium">
      Дата и время ответа
      <input type="datetime-local" className={FIELD} value={value.value} min={localInputValue(new Date())}
        onChange={(event) => onChange({ preset: 'custom', value: event.target.value })} />
    </label>}
    {chosen && !Number.isNaN(chosen.getTime()) && <p className="text-xs text-[var(--text-secondary)]">
      Ответить до {supplyDate(chosen.toISOString())}
    </p>}
  </fieldset>;
}

function restoreDraft(key: string): RequestDraft {
  const saved = readRequestDraft(key);
  const { preset, value } = saved.due;
  // Сохранённый пресет мог сдвинуться. В этом случае показываем исходное абсолютное время.
  const current = duePresets().find((item) => item.key === preset);
  const due: DueChoice = !value || preset === 'none' ? noDue
    : preset === 'custom' || current?.value === value ? { preset, value } : { preset: 'custom', value };
  return { ...saved, due };
}

/** Ключ идемпотентности операции. Префикс разводит пространства ключей (например, повторный запрос и сообщения чата). */
export function operationKey(prefix = '') {
  return prefix + Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Форма отправки: передача, сообщение или итоговый ответ. */
function Composer({ mode, actorId, companyId, url, requestId, handoffNote, sent, refresh, close, answerCycle, locked, compact = false, fileOnly = false, bare = false }: {
  mode: Mode; actorId: number; companyId: string; url: string; requestId: number; handoffNote?: string;
  sent: () => void; refresh: () => void; close?: () => void;
  answerCycle?: number; locked?: string; compact?: boolean; fileOnly?: boolean;
  /** Без собственной панели — внутри шторки. */
  bare?: boolean;
}) {
  const key = requestDraftKey(actorId, companyId, url, `${mode}${fileOnly ? ':files' : ''}${answerCycle === undefined ? '' : `:${answerCycle}`}`);
  const [draft, setDraft] = useState(() => restoreDraft(key));
  const { text, due, files, attempt } = draft;
  // Ответ снабжения: цены по позициям, которые запросил менеджер (или одна цена по заявке без позиций).
  // Снабженцу сервер отдаёт только отмеченные строки, поэтому «позиций нет» решает общий `line_count`, а не длина списка:
  // «Цена по заявке» — только у заявки без позиций; позиции есть, но ни одна не запрошена — блока цен нет.
  const linesData = useRequestData<RequestLines & { line_count?: number }>(mode === 'answer' ? `/api/requests/${requestId}/lines` : null, 0)?.data;
  const quoteLines = linesData?.lines.filter((line) => line.needs_supply) ?? [];
  const lineCount = linesData ? linesData.line_count ?? linesData.lines.length : null;
  const showQuotes = lineCount !== null && (lineCount === 0 || quoteLines.length > 0);
  const quotes = draft.quotes ?? {};
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [verification, retryVerification] = useState(0);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const mounted = useRef(false);
  const [session] = useState(requestDraftSession);
  const operationKind = mode === 'messages' ? 'message' : mode;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function update(patch: Partial<RequestDraft>) {
    if (session !== requestDraftSession()) return;
    const next = { ...draft, ...patch };
    writeRequestDraft(key, next);
    setDraft(next);
  }

  function acknowledge(confirmed: RequestAttempt) {
    if (session !== requestDraftSession()) return;
    const saved = readRequestDraft(key);
    if (saved.attempt?.key !== confirmed.key) return;
    if (!matchesRequestAttempt(saved, confirmed)) {
      if (mounted.current) {
        setError('');
        setConfirmation('Первая версия сохранена. Изменённый черновик остался в форме.');
      }
      return;
    }
    clearRequestDraft(key);
    if (mounted.current) {
      setDraft(emptyRequestDraft());
      sent();
    }
  }

  const confirmLocked = useEffectEvent((messageId: number | null, confirmed: RequestAttempt) => {
    if (messageId !== null) acknowledge(confirmed);
    else setError('');
  });

  useEffect(() => {
    if (!locked || !attempt || busy) return;
    const controller = new AbortController();
    void lookupRequestOperation(companyId, url, operationKind, attempt.key, controller.signal).then(({ message_id }) => {
      if (!controller.signal.aborted) confirmLocked(message_id, attempt);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Не удалось проверить результат отправки. Черновик сохранён.');
    });
    return () => controller.abort();
  }, [locked, attempt, busy, companyId, url, operationKind, verification]);

  function pick(picked: FileList | null) {
    if (!picked?.length) return;
    const updated = [...files, ...Array.from(picked)];
    if (updated.length > 5 || updated.some((file) => file.size > 8 * BYTE_LIMIT)
        || updated.reduce((sum, file) => sum + file.size, 0) > 24 * BYTE_LIMIT) {
      setError('До 5 файлов, 8 МБ на файл, 24 МБ за отправку.');
      return;
    }
    setError('');
    update({ files: updated });
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || locked || session !== requestDraftSession()) return;
    const priced = mode === 'answer' && showQuotes ? buildLineQuotes(quoteLines, quotes) : { quotes: [] };
    if ('error' in priced) {
      setError(priced.error);
      return;
    }
    if (!files.length && !priced.quotes.length && (fileOnly || (mode !== 'handoff' && !text.trim()))) {
      setError(fileOnly ? 'Приложите хотя бы один файл.' : showQuotes && mode === 'answer' ? 'Добавьте текст, файл или цену.' : 'Добавьте текст или файл.');
      return;
    }
    const lateDue = mode === 'handoff' ? dueError(due.value) : '';
    if (lateDue) {
      setError(lateDue);
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      let sending = attempt;
      if (sending && !matchesRequestAttempt(draft, sending)) {
        const { message_id } = await lookupRequestOperation(companyId, url, operationKind, sending.key);
        if (!mounted.current || session !== requestDraftSession()) return;
        if (message_id !== null && mode !== 'messages') {
          acknowledge(sending);
          refresh();
          return;
        }
        sending = undefined;
      }
      if (!sending) {
        sending = {
          key: operationKey(), text, dueValue: due.value, hasFiles: files.length > 0, files,
          quotesValue: quotesSignature(quotes),
        };
        update({ attempt: sending });
      }
      const form = new FormData();
      form.set('operation_key', sending.key);
      form.set('body', text);
      if (mode === 'handoff' && due.value) form.set('due_at', new Date(due.value).toISOString());
      if (mode === 'answer' && answerCycle !== undefined) form.set('expected_answer_id', String(answerCycle));
      for (const file of files) form.append('files', file);
      if (priced.quotes.length) form.set('line_quotes', JSON.stringify(priced.quotes));
      await supplyRequest(companyId, `${url}/${mode}`, { method: 'POST', body: form });
      acknowledge(sending);
    } catch (issue) {
      if (mounted.current && session === requestDraftSession()) {
        setError(issue instanceof Error ? issue.message : 'Не удалось отправить.');
        if (mode !== 'messages') refresh();
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const frame = compact ? 'grid grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-2' : bare ? 'grid gap-3' : 'crm-panel grid gap-3 p-3';
  return <form className={frame} onSubmit={(event) => void submit(event)}>
    <label className={compact ? "col-start-2 row-start-1" : "grid gap-1 text-sm font-medium"}>
      <span className={compact ? 'sr-only' : undefined}>{mode === 'messages' ? 'Сообщение' : mode === 'handoff' ? 'Комментарий (необязательно)' : 'Итоговый ответ'}</span>
      <textarea className={compact ? `${FIELD} block max-h-32 resize-y text-[16px]!` : FIELD} placeholder={compact ? "Сообщение…" : undefined} value={text} onChange={(event) => update({ text: event.target.value })} maxLength={4000} rows={compact ? 1 : 3} disabled={busy} readOnly={!!locked} />
    </label>
    {mode === 'handoff' && handoffNote && <p className="text-sm font-medium">{handoffNote}</p>}
    {mode === 'answer' && showQuotes && <SupplyLineQuotes lines={quoteLines} value={quotes} disabled={busy || !!locked}
      onChange={(next) => { setError(''); update({ quotes: next }); }} />}
    {mode === 'answer' && files.some((file) => /\.xlsx$/i.test(file.name)) && <p className="text-xs text-[var(--text-secondary)]">
      Для черновика КП приложите один Excel. Для подтверждённой цены используйте заголовок «Цена клиенту за единицу, руб. с НДС».
      Доступное количество укажите отдельно от запрошенного.
    </p>}
    {mode === 'handoff' && <DuePicker optional legend="Срок ответа (необязательно)" value={due} disabled={busy || !!locked}
      onChange={(value) => { setError(''); update({ due: value }); }} />}
    <div className={compact ? "col-start-1 row-start-1 flex gap-1" : "flex flex-wrap gap-2"}>
      <label className={compact ? `${BUTTON} relative w-11 p-0 focus-within:ring-2` : BUTTON}>
        {compact ? <><Paperclip className="size-5" aria-hidden /><span className="sr-only">Прикрепить файлы</span></> : 'Прикрепить файлы'}
        <input type="file" className="sr-only" multiple accept={FILE_TYPES} disabled={busy || !!locked} onChange={(event) => {
          pick(event.currentTarget.files);
          event.currentTarget.value = '';
        }} />
      </label>
      <label className={compact ? `${BUTTON} relative w-11 p-0 focus-within:ring-2` : `${BUTTON} sm:hidden!`}>
        {compact ? <><Camera className="size-5" aria-hidden /><span className="sr-only">Снять фото</span></> : 'Снять фото'}
        <input type="file" className="sr-only" accept="image/*" capture="environment" disabled={busy || !!locked} onChange={(event) => {
          pick(event.currentTarget.files);
          event.currentTarget.value = '';
        }} />
      </label>
    </div>
    {!compact && <p className="text-xs text-[var(--text-secondary)]">Фото, PDF, документы и таблицы. До 5 файлов, 8 МБ на файл, 24 МБ за отправку.</p>}
    {!!files.length && <ul className={`col-span-full grid gap-1 text-sm ${compact ? 'max-h-24 overflow-y-auto' : ''}`}>{files.map((file, index) =>
      <li key={index} className="crm-control flex min-w-0 items-center justify-between gap-2 px-2">
        <span className="break-all">{file.name}</span>
        <button className="min-h-11 px-2 font-medium" type="button" disabled={busy || !!locked} aria-label={`Убрать ${file.name}`}
          onClick={() => update({ files: files.filter((_, position) => position !== index) })}>Убрать</button>
      </li>)}
    </ul>}
    {locked && <output className="col-span-full text-sm">{locked}</output>}
    {confirmation && <output className="col-span-full text-sm">{confirmation}</output>}
    {error && <p className="col-span-full text-sm text-red-600" role="alert">{error}</p>}
    <div className={compact ? "col-start-3 row-start-1" : "flex flex-wrap gap-2"}>
      {locked && attempt && error && <button className={BUTTON} type="button" onClick={() => retryVerification((value) => value + 1)}>
        Проверить отправку
      </button>}
      <button className={compact ? `${PRIMARY} w-11 p-0` : PRIMARY} type="submit" disabled={busy || !!locked}
        aria-label={compact ? MODE_LABELS[mode] : undefined} aria-busy={busy}>
        {compact ? <Send className="size-5" aria-hidden /> : busy ? 'Отправляем…' : fileOnly ? 'Загрузить файл' : MODE_LABELS[mode]}
      </button>
      {close && <button className={BUTTON} type="button" onClick={close} disabled={busy}>Отмена</button>}
    </div>
  </form>;
}

/**
 * Полоса основной кнопки. Телефон: у нижнего края экрана (портал — не зависит от высоты родителя) и отступ
 * в потоке под ней. Десктоп: липкая полоса внизу своей колонки.
 */
export function RequestActionBar({ mobile, children }: { mobile: boolean; children: ReactNode }) {
  const bar = <fieldset aria-label="Основное действие" className="crm-panel crm-sticky flex min-w-0 items-center gap-2 p-2">{children}</fieldset>;
  if (!mobile) return <div className="sticky bottom-3 z-20">{bar}</div>;
  return <>
    <div aria-hidden className="h-20" />
    {createPortal(<div className="crm-request-ui fixed inset-x-0 bottom-0 z-40 px-2 pb-[max(env(safe-area-inset-bottom),0.5rem)] md:hidden">{bar}</div>, document.body)}
  </>;
}

// ---- Связь с карточкой заявки менеджера ----

/** Что переписка сообщает карточке заявки: снабжение, права, итоговый ответ и управление формой передачи. */
export type RequestThreadState = {
  thread?: Thread;
  answer?: ChatMessage;
  loading: boolean;
  refresh: () => void;
  openHandoff: () => void;
};
export type RequestChatBridge = {
  report: (state: RequestThreadState) => void;
  /** Обновить карточку (история) и список после отправки из переписки. */
  reloadDetail: () => void;
  /** Позиции заявки: лист передачи показывает, сколько из них уйдёт в снабжение. */
  lines?: { total: number; needSupply: number };
};
/** Даёт карточка заявки (request-detail.tsx); без неё переписка работает сама по себе. */
export const RequestChatBridgeContext = createContext<RequestChatBridge | null>(null);

function dropHandoffParam() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('handoff')) return;
  url.searchParams.delete('handoff');
  window.history.replaceState(window.history.state, '', url);
}


type RequestChatProps = {
  companyId: string;
  requestId: number;
  scope: Scope;
  reload: () => void;
  onAccessLost?: () => void;
  mobileTab?: 'card' | 'chat' | 'files';
  messageId?: number | 'answer' | 'unread';
  creatorUserId?: number | null;
  creatorName?: string | null;
  summaryTarget?: HTMLElement | null;
};

export function RequestChat(props: RequestChatProps) {
  const { user, company } = useAuth();
  const { companyId, scope, requestId } = props;
  if (!user) return null;
  return <RequestConversation key={`${companyId}:${scope}:${requestId}:${user.id}`} {...props}
    actorId={user.id} supplierUserId={company?.role === 'supplier' ? user.id : undefined} />;
}

function RequestConversation({
  companyId, requestId, scope, reload, onAccessLost, mobileTab, messageId, creatorUserId, creatorName, summaryTarget, actorId, supplierUserId,
}: RequestChatProps & { actorId: number; supplierUserId?: number }) {
  const url = `/api/${scope}/${requestId}`;
  const bridge = useContext(RequestChatBridgeContext);
  const [snapshot, setSnapshot] = useState<{
    thread: Thread;
    older?: { messages: ChatMessage[]; before: number | null };
  }>();
  const { thread, older } = snapshot ?? {};
  // Шторки переписки: передача (менеджер), итоговый ответ и меню (снабжение).
  const [sheet, setSheet] = useState<'handoff' | 'answer' | 'menu' | null>(null);
  const [answerSheetCycle, setAnswerSheetCycle] = useState(0);
  const [releaseVersion, setReleaseVersion] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [sheetError, setSheetError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [filesComposer, setFilesComposer] = useState(false);
  const [desktopFilesOpen, setDesktopFilesOpen] = useState(false);
  const [requestedBefore, setRequestedBefore] = useState<number>();
  const [historyLimit, setHistoryLimit] = useState(PAGE_SIZE);
  const [revision, setRevision] = useState(0);
  const [resolvedLink, setResolvedLink] = useState<{ link: 'answer' | 'unread'; id: number }>();
  const markedThrough = useRef(0);
  const rejectedThrough = useRef(0);
  const section = useRef<HTMLElement>(null);
  const scrolledTarget = useRef<number | null>(null);
  const scrollAfterSend = useRef<number | null>(null);
  const chatEnd = useRef<HTMLDivElement>(null);
  const desktopMessages = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const revoked = useRef(false);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const openHandoff = useCallback(() => setSheet('handoff'), []);
  const loseAccess = useCallback(() => {
    if (revoked.current) return;
    revoked.current = true;
    setSnapshot(undefined);
    setUnavailable(true);
    onAccessLost?.();
    reload();
  }, [onAccessLost, reload]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (unavailable) return;
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading || revoked.current || document.visibilityState === 'hidden') return;
      loading = true;
      try {
        const data = await supplyRequest<Thread>(companyId, `${url}/messages`, { signal: controller.signal });
        if (controller.signal.aborted || revoked.current) return;
        setSnapshot((previous) => {
          const first = data.messages[0]?.id;
          const previousLast = previous?.thread.messages.at(-1)?.id;
          if (!previous || !first || !previousLast || first > previousLast) return { thread: data };
          // Keep the already loaded history contiguous when a poll rolls the latest page forward.
          const earlier = previous.thread.messages.filter((message) => message.id < first);
          return {
            thread: { ...data, before: previous.thread.before, messages: [...earlier, ...data.messages] },
            older: previous.older,
          };
        });
      } catch (issue) {
        if (!controller.signal.aborted && !revoked.current) {
          if (isAccessLost(issue)) loseAccess();
          else setError(issue instanceof Error ? issue.message : 'Не удалось открыть переписку.');
        }
      } finally {
        loading = false;
      }
    }
    function onVisibilityChange() { void load(); }
    void load();
    const interval = window.setInterval(() => void load(), 15_000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [companyId, url, revision, unavailable, loseAccess]);

  const { indexedMessages, messages } = useMemo(() => {
    const index = new Map<number, ChatMessage>();
    for (const message of [...older?.messages ?? [], ...thread?.messages ?? []]) index.set(message.id, message);
    return { indexedMessages: index, messages: [...index.values()].sort((first, second) => first.id - second.id) };
  }, [older, thread]);
  const before = older ? older.before : thread?.before;
  const viewingChat = !mobileTab || mobileTab === 'chat';
  const chatLink = viewingChat ? messageId : undefined;
  const incoming = messages.filter((message) => message.actor_user_id !== actorId);
  const finalAnswer = useMemo(() => messages.findLast((message) => message.kind === 'answer'), [messages]);
  const observerUnread = Math.max(0, (thread?.personal_message_count ?? 0)
    - (chatLink === 'unread' && actorId ? readObservedRequest(companyId, actorId, requestId) : 0));
  const symbolicTarget = chatLink === 'answer'
    ? finalAnswer?.id
    : chatLink === 'unread' && observerUnread > 0 ? incoming.at(-observerUnread)?.id : undefined;
  const targetId = typeof chatLink === 'number' ? chatLink
    : resolvedLink && resolvedLink.link === chatLink ? resolvedLink.id : symbolicTarget;
  // Keep the symbolic link pointing at the same message after its unread count changes.
  if ((chatLink === 'answer' || chatLink === 'unread') && symbolicTarget !== undefined && resolvedLink?.link !== chatLink) {
    setResolvedLink({ link: chatLink, id: symbolicTarget });
  } else if (resolvedLink && resolvedLink.link !== chatLink) {
    setResolvedLink(undefined);
  }
  const targetFound = targetId !== undefined && indexedMessages.has(targetId);
  const targetIndex = targetFound ? messages.findIndex((message) => message.id === targetId) : -1;
  const visibleLimit = targetIndex < 0 ? historyLimit : Math.max(historyLimit, messages.length - targetIndex);
  const visibleMessages = messages.slice(-visibleLimit);
  const hasEarlier = !!before || visibleMessages.length < messages.length;
  const targetNeedsHistory = !!chatLink && !targetFound && (typeof chatLink === 'number'
    ? chatLink < (before ?? 0) : chatLink === 'answer' || observerUnread > 0);
  // На «Карточке» (телефон) и в сводке (десктоп) нужен итоговый ответ — там история догружается целиком.
  const automaticHistory = !!summaryTarget || desktopFilesOpen || mobileTab === 'files' || mobileTab === 'card' || targetNeedsHistory;
  const loadingHistory = !!thread && !!before && !historyError && (automaticHistory || requestedBefore === before);

  // Карточка заявки менеджера строит степпер, основную кнопку и блок ответа по этим данным.
  useEffect(() => {
    bridge?.report({ thread, answer: finalAnswer, loading: loadingHistory, refresh, openHandoff });
  }, [bridge, thread, finalAnswer, loadingHistory, refresh, openHandoff]);

  useEffect(() => {
    if (!loadingHistory || !before) return;
    const controller = new AbortController();
    void supplyRequest<Thread>(companyId, `${url}/messages?before=${before}`, { signal: controller.signal }).then((earlier) => {
      if (controller.signal.aborted || revoked.current) return;
      setSnapshot((previous) => {
        if (!previous || (previous.older ? previous.older.before : previous.thread.before) !== before) return previous;
        return { ...previous, older: { messages: [...earlier.messages, ...previous.older?.messages ?? []], before: earlier.before } };
      });
    }).catch((issue) => {
      if (controller.signal.aborted || revoked.current) return;
      if (isAccessLost(issue)) loseAccess();
      else setHistoryError(issue instanceof Error ? issue.message : 'Не удалось загрузить сообщения.');
    });
    return () => controller.abort();
  }, [before, companyId, loadingHistory, loseAccess, url]);

  function retryHistory() {
    setHistoryError('');
    if (before) setRequestedBefore(before);
  }

  function loadEarlier() {
    const expandedLimit = visibleLimit + PAGE_SIZE;
    setHistoryLimit(expandedLimit);
    if (before && messages.length < expandedLimit) retryHistory();
  }

  useEffect(() => {
    if (mobileTab !== 'chat') return;
    const viewport = window.visualViewport;
    if (!viewport) return;
    function moveComposer() {
      const field = composer.current;
      if (!field || !viewport) return;
      const keyboard = field.contains(document.activeElement)
        ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
      field.style.bottom = `${keyboard + 4}px`;
    }
    viewport.addEventListener('resize', moveComposer);
    viewport.addEventListener('scroll', moveComposer);
    document.addEventListener('focusin', moveComposer);
    document.addEventListener('focusout', moveComposer);
    moveComposer();
    return () => {
      viewport.removeEventListener('resize', moveComposer);
      viewport.removeEventListener('scroll', moveComposer);
      document.removeEventListener('focusin', moveComposer);
      document.removeEventListener('focusout', moveComposer);
    };
  }, [mobileTab]);

  const last = thread?.messages.at(-1)?.id ?? 0;
  useLayoutEffect(() => {
    if (!viewingChat) {
      scrolledTarget.current = null;
      return;
    }
    if (!last || !section.current?.getClientRects().length) return;
    const panel = desktopMessages.current;
    if (scrollAfterSend.current !== null && last > scrollAfterSend.current) {
      scrollAfterSend.current = null;
      if (panel) panel.scrollTop = panel.scrollHeight;
      else chatEnd.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      return;
    }
    if (chatLink !== undefined) {
      if (targetId === undefined || !targetFound || scrolledTarget.current === targetId) return;
      section.current.querySelector(`#request-message-${targetId}`)?.scrollIntoView({ block: mobileTab === 'chat' ? 'start' : 'nearest', behavior: 'instant' });
      scrolledTarget.current = targetId;
      return;
    }
    if (scrolledTarget.current === 0) return;
    if (mobileTab === 'chat') chatEnd.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    if (panel) panel.scrollTop = panel.scrollHeight;
    scrolledTarget.current = 0;
  }, [chatLink, viewingChat, mobileTab, targetFound, targetId, last]);

  const visibleCursor = useVisibleRequestCursor({
    active: viewingChat && !unavailable,
    chatKey: `${mobileTab ?? 'desktop'}:${chatLink ?? ''}:${targetId ?? ''}`,
    targetId: targetFound ? targetId : undefined,
    waitForTarget: chatLink !== undefined && !targetFound,
    first: visibleMessages[0]?.id,
    last,
    section,
    panel: desktopMessages,
    composer,
  });
  const readThrough = indexedMessages.has(visibleCursor) ? visibleCursor : 0;
  const canReadMark = thread?.can_read_mark;
  const newerIncoming = canReadMark ? 0 : incoming.filter((message) => message.id > readThrough).length;
  const personalCount = Math.max(0, (thread?.personal_message_count ?? 0) - newerIncoming);
  useEffect(() => {
    if (!viewingChat || revoked.current || !readThrough || !actorId || readThrough <= markedThrough.current
        || (canReadMark && readThrough === rejectedThrough.current)
        || document.visibilityState === 'hidden' || !section.current?.getClientRects().length) return;
    const controller = new AbortController();
    if (!canReadMark) {
      if (personalCount > readObservedRequest(companyId, actorId, requestId)) {
        markObservedRequest(companyId, actorId, requestId, personalCount);
        reload();
      }
      markedThrough.current = readThrough;
      return;
    }
    void supplyRequest(companyId, `${url}/messages/read`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message_id: readThrough }), signal: controller.signal,
    }).then(() => {
      if (controller.signal.aborted || revoked.current) return;
      markedThrough.current = readThrough;
      reload();
    }).catch((issue) => {
      if (!controller.signal.aborted && !revoked.current && isAccessLost(issue)) {
        rejectedThrough.current = readThrough;
        refresh();
      }
    });
    return () => controller.abort();
  }, [companyId, url, readThrough, requestId, canReadMark, personalCount, actorId, refresh, reload, viewingChat, thread]);

  async function claim() {
    setClaiming(true);
    setError('');
    try {
      await supplyRequest(companyId, `${url}/claim`, { method: 'POST' });
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось взять заявку.');
    } finally {
      if (mounted.current) {
        setClaiming(false);
        refresh();
        reload();
      }
    }
  }

  async function release() {
    setReleasing(true);
    setSheetError('');
    try {
      await supplyRequest(companyId, `${url}/release`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected_claim_event_id: releaseVersion }),
      });
      if (mounted.current) setSheet(null);
    } catch (issue) {
      if (mounted.current) setSheetError(issue instanceof Error ? issue.message : 'Не удалось снять заявку.');
    } finally {
      if (mounted.current) {
        setReleasing(false);
        refresh();
        reload();
      }
    }
  }

  function closeSheet() {
    if (sheet === 'handoff') dropHandoffParam();
    setSheet(null);
    setSheetError('');
  }

  function sent() {
    if (!mounted.current || revoked.current) return;
    if (viewingChat) scrollAfterSend.current = last;
    if (sheet) closeSheet();
    setFilesComposer(false);
    refresh();
    // Карточка менеджера обновляет и историю (передача, ответ), не только список.
    if (bridge) bridge.reloadDetail();
    else reload();
  }

  async function download(fileId: number, filename: string) {
    if (revoked.current) return;
    setError('');
    try {
      await downloadApiFile(withCompanyContext(`${url}/files/${fileId}`, companyId), 'Не удалось скачать файл.', filename);
    } catch (issue) {
      if (!revoked.current) {
        setError(issue instanceof Error ? issue.message : 'Не удалось скачать файл.');
        if (isAccessLost(issue)) refresh();
      }
    }
  }

  // Основная кнопка снабженца: «Взять в работу» → «Отправить ответ». Остальное — в меню «⋯».
  const supplyPrimary = scope === 'supply' && thread ? thread.can_claim ? 'claim' : thread.can_answer ? 'answer' : null : null;
  const answerCycle = thread?.last_answer_id ?? finalAnswer?.id ?? 0;
  const handoffLocked = !thread?.can_handoff
    ? thread?.supply ? 'Заявка передана в снабжение.' : 'Передача заявки сейчас недоступна.'
    : undefined;
  const answerLocked = thread?.supply?.answered_at ? 'Ответ менеджеру уже отправлен.'
    : answerCycle !== answerSheetCycle ? 'Открыт новый цикл ответа. Закройте эту форму, чтобы начать новый ответ.'
      : !thread?.can_answer ? 'Отправка ответа сейчас недоступна.' : undefined;
  const handoffNote = bridge?.lines
    ? `Уйдут в снабжение: ${bridge.lines.needSupply} из ${bridge.lines.total} позиций` : undefined;
  const composerProps = { actorId, companyId, url, requestId, handoffNote, sent, refresh };
  const supplyActions = supplyPrimary || thread?.can_release ? <>
    {supplyPrimary === 'claim' && <button className={`${PRIMARY} flex-1`} type="button" disabled={claiming}
      onClick={() => void claim()}>Взять в работу</button>}
    {supplyPrimary === 'answer' && <button className={`${PRIMARY} flex-1`} type="button"
      onClick={() => { setAnswerSheetCycle(answerCycle); setSheet('answer'); }}>Отправить ответ</button>}
    {thread?.can_release && <button className={`${ICON_BUTTON} ${supplyPrimary ? '' : 'ml-auto'}`} type="button"
      aria-label="Действия по заявке" onClick={() => { setReleaseVersion(thread.claim_event_id ?? null); setSheet('menu'); }}>
      <MoreHorizontal className="size-5" aria-hidden />
    </button>}
  </> : null;
  const handoffButton = scope === 'requests' && thread?.can_handoff && <button className={`${PRIMARY} w-full`} type="button"
    onClick={openHandoff}>Отправить в снабжение</button>;
  const chatTitle = scope === 'supply' ? 'Переписка с менеджером' : 'Переписка со снабжением';

  const sheets = <>
    <CrmSheet open={sheet === 'handoff'} onClose={closeSheet} title="Передача в снабжение">
      {sheet === 'handoff' && <Composer {...composerProps} bare mode="handoff" locked={handoffLocked} close={closeSheet} />}
    </CrmSheet>
    <CrmSheet open={sheet === 'answer'} onClose={closeSheet} title="Ответ менеджеру">
      {sheet === 'answer' && <Composer {...composerProps} bare mode="answer" answerCycle={answerSheetCycle} locked={answerLocked} close={closeSheet} />}
    </CrmSheet>
    <CrmSheet open={sheet === 'menu'} onClose={closeSheet} title="Действия по заявке">
      <div className="grid gap-2">
        {thread?.can_release && <button className={MENU_ITEM} type="button" disabled={releasing} onClick={() => void release()}>Снять с себя</button>}
        {thread?.can_release && <p className="text-xs text-[var(--text-secondary)]">Заявка вернётся во вкладку «Свободные», её сможет взять другой снабженец.</p>}
        {sheetError && <p className="text-sm text-red-600" role="alert">{sheetError}</p>}
      </div>
    </CrmSheet>
  </>;

  const assigneeUserId = scope === 'supply' && thread?.can_chat ? supplierUserId : undefined;
  // Подпись статуса — только из словаря request-status.ts (менеджер и снабжение видят свои формулировки).
  const supplyKey = thread?.supply ? thread.supply.answered_at ? 'answered' : thread.supply.assignee_name ? 'claimed' : 'pending' : null;
  const statusView = thread?.supply && supplyKey ? scope === 'supply'
    ? supplyStatus({ supply_status: supplyKey, assignee_name: thread.supply.assignee_name, assignee_user_id: assigneeUserId }, supplierUserId)
    : managerStatus({ supply_status: supplyKey, assignee_name: thread.supply.assignee_name, answer_unread: false })
    : null;
  const summary = thread && <>
    <MobileSupplySummary thread={thread} messages={messages} creatorUserId={creatorUserId}
      creatorName={creatorName} assigneeUserId={assigneeUserId} loading={loadingHistory} />
    {scope === 'supply' && finalAnswer && <SupplyAnswerCard message={finalAnswer} companyId={companyId} url={url} download={download}>
      {thread.can_chat && finalAnswer.id === answerCycle && finalAnswer.files.some((file) => /\.xlsx$/i.test(file.filename)) &&
        <SupplyExcelReview key={answerCycle} companyId={companyId} url={url} answerId={answerCycle} />}
    </SupplyAnswerCard>}
  </>;

  const targetMissing = chatLink !== undefined && !loadingHistory && !historyError && !targetFound;
  function authorRole(item: ChatMessage) {
    if (item.actor_user_id === creatorUserId) return ' · Создатель заявки';
    if (item.actor_user_id === supplierUserId || item.actor_user_id === finalAnswer?.actor_user_id) return ' · Снабжение';
    return '';
  }

  if (unavailable) return <p role="alert">Заявка недоступна.</p>;

  if (mobileTab) return <section ref={section} aria-label={mobileTab === 'card' ? 'Сведения о снабжении'
    : mobileTab === 'files' ? 'Файлы заявки' : chatTitle}
    className="grid min-w-0 gap-3">
    {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">
      {error}
      <button className={BUTTON} type="button" onClick={() => { setError(''); refresh(); }}>Обновить</button>
    </div>}
    {historyError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">
      {historyError}
      <button className={BUTTON} type="button" onClick={retryHistory}>Повторить</button>
    </div>}
    {!thread && !error && <output className="text-sm">Загружаем данные снабжения…</output>}
    {thread && mobileTab === 'card' && <>
      {summary}
      {supplyActions && <RequestActionBar mobile>{supplyActions}</RequestActionBar>}
    </>}
    {thread && mobileTab === 'files' && <>
      <MobileFileList companyId={companyId} messages={messages} url={url} download={download} loading={loadingHistory} complete={!before} />
      {thread.can_chat && (filesComposer
        ? <Composer {...composerProps} fileOnly mode="messages" close={() => setFilesComposer(false)} />
        : <button type="button" className={`${BUTTON} w-full gap-2`} onClick={() => setFilesComposer(true)}>
          <Paperclip className="size-5" aria-hidden /> Добавить файл
        </button>)}
      {supplyActions && <RequestActionBar mobile>{supplyActions}</RequestActionBar>}
    </>}
    {thread && mobileTab === 'chat' && <>
      <DueBadge view={dueView(thread.supply?.due_at, !!thread.supply?.answered_at)} className="w-fit" />
      {!thread.supply && <p className="text-sm text-[var(--text-secondary)]">Заявка ещё не передана в снабжение.</p>}
      {hasEarlier && <button className={`${BUTTON} justify-self-center`} type="button" disabled={loadingHistory} onClick={loadEarlier}>
        {loadingHistory ? 'Загружаем сообщения…' : 'Загрузить предыдущие сообщения'}
      </button>}
      {targetMissing && <output className="text-sm text-[var(--text-secondary)]">Сообщение не найдено.</output>}
      {!!visibleMessages.length && <ol className="grid gap-3">
        {visibleMessages.map((item) => {
          const own = item.actor_user_id === actorId;
          const targeted = item.id === targetId;
          return <li id={`request-message-${item.id}`} data-chat-message={item.id} aria-current={targeted || undefined} key={item.id}
            className={`crm-panel crm-message grid w-fit min-w-0 max-w-[90%] scroll-mt-32 gap-2 px-3 py-2.5
              ${own ? 'crm-message--own ml-auto' : 'mr-auto'}`}>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
              <strong className="text-sm [overflow-wrap:anywhere]">{item.actor_name}
                {authorRole(item)}
              </strong>
              <time className="ml-auto text-xs text-[var(--text-secondary)]">{supplyDate(item.created_at)}</time>
            </div>
            {item.kind === 'handoff' && <p className="text-xs font-medium text-[var(--text-secondary)]">Передача в снабжение</p>}
            {item.kind === 'answer' && <p className="crm-badge crm-badge--ready w-fit rounded-md px-2 py-1 text-xs font-semibold">Итоговый ответ снабжения</p>}
            {item.body && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{item.body}</p>}
            {item.files.map((file) => <MobileChatAttachment key={file.id} file={file} companyId={companyId} url={url} download={download} />)}
          </li>;
        })}
      </ol>}
      {(thread.can_chat || supplyActions || handoffButton) && <div ref={composer} className="crm-panel crm-sticky sticky bottom-1 z-10 grid gap-2 p-2">
        {supplyActions && <fieldset aria-label="Основное действие" className="flex min-w-0 items-center gap-2">{supplyActions}</fieldset>}
        {handoffButton}
        {thread.can_chat && <Composer {...composerProps} compact mode="messages" />}
      </div>}
      <div ref={chatEnd} />
    </>}
    {sheets}
  </section>;

  return <section ref={section} className="crm-panel grid min-w-0 gap-4 p-4">
    {summaryTarget && summary && createPortal(summary, summaryTarget)}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">{chatTitle}</h2>
      <button className={BUTTON} type="button" onClick={() => { setError(''); refresh(); }}>Обновить</button>
    </div>
    {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
    {historyError && <div className="flex flex-wrap items-center gap-2 text-sm text-red-600" role="alert">
      {historyError}
      <button className={BUTTON} type="button" onClick={retryHistory}>Повторить</button>
    </div>}
    {!thread && !error && <output className="text-sm">Загружаем переписку…</output>}
    {thread && !thread.supply && !summaryTarget && <p className="text-sm text-[var(--text-secondary)]">Заявка ещё не передана в снабжение.</p>}
    {thread?.supply && !summaryTarget && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[var(--text-secondary)]">
      {statusView && <RequestStatusChip view={statusView} />}
      <DueBadge view={dueView(thread.supply.due_at, !!thread.supply.answered_at)} />
      {thread.supply.answered_at && thread.supply.assignee_name && <span>Исполнитель: {thread.supply.assignee_name}</span>}
    </div>}
    {thread && targetMissing && <output className="text-sm text-[var(--text-secondary)]">Сообщение не найдено.</output>}
    {thread?.supply && !!visibleMessages.length && <div ref={desktopMessages}
      className="grid max-h-[50dvh] min-w-0 gap-3 overflow-y-auto p-1">
      {hasEarlier && <button className={`${BUTTON} justify-self-start`} type="button" disabled={loadingHistory}
        onClick={loadEarlier}>{loadingHistory ? 'Загружаем сообщения…' : 'Загрузить предыдущие сообщения'}</button>}
      <ol className="grid gap-3">
      {visibleMessages.map((item) => <li id={`request-message-${item.id}`} data-chat-message={item.id} aria-current={item.id === targetId || undefined}
        key={item.id} className={`crm-panel crm-message grid min-w-0 max-w-xl gap-2 p-3
          ${item.actor_user_id === actorId ? 'crm-message--own ml-auto' : 'mr-auto'}`}>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
          <strong className="[overflow-wrap:anywhere]">{item.actor_name}
            {authorRole(item)}
          </strong>
          <time className="text-xs text-[var(--text-secondary)]" dateTime={`${item.created_at}Z`}>{supplyDate(item.created_at)}</time>
        </div>
        {item.kind === 'handoff' && <p className="text-sm font-medium">Передача в снабжение</p>}
        {item.kind === 'answer' && <p className="crm-badge crm-badge--ready w-fit rounded-md px-2 py-1 text-sm font-medium">Ответ снабжения</p>}
        {item.body && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{item.body}</p>}
        {item.files.map((file) => <MobileChatAttachment key={file.id} file={file} companyId={companyId} url={url} download={download} />)}
      </li>)}
      </ol>
    </div>}
    {thread?.supply && <details className="crm-control grid min-w-0 gap-2 p-2" onToggle={(event) => setDesktopFilesOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer p-2 text-sm font-medium">Файлы заявки</summary>
      {desktopFilesOpen && <MobileFileList companyId={companyId} messages={messages} url={url}
        download={download} loading={loadingHistory} complete={!before} />}
    </details>}
    {thread?.can_chat && <Composer {...composerProps} mode="messages" />}
    {!bridge && handoffButton}
    {supplyActions && <RequestActionBar mobile={false}>{supplyActions}</RequestActionBar>}
    {sheets}
  </section>;
}

function SupplyExcelReview({ companyId, url, answerId }: { companyId: string; url: string; answerId: number }) {
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);

  async function check() {
    setBusy(true);
    try {
      const result = await supplyRequest<{ status: string; answerId?: number; issues?: string[] }>(companyId, `${url}/offer-excel`);
      if (result.answerId !== undefined && result.answerId !== answerId) {
        setIssues(['Появился новый ответ. Обновите заявку.']);
      } else {
        setIssues(result.issues ?? [result.status === 'ready' ? 'Excel готов для черновика КП.' : 'В ответе нет файла Excel.']);
      }
    } catch (failure) {
      setIssues([failure instanceof Error ? failure.message : 'Не удалось проверить Excel.']);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button className={BUTTON} type="button" disabled={busy} onClick={() => void check()}>
      {busy ? 'Проверяем Excel…' : 'Проверить Excel для КП'}
    </button>
    {!!issues.length && <ul aria-live="polite" className="list-disc pl-5 text-sm">
      {issues.map((issue, index) => <li key={index}>{issue}</li>)}
    </ul>}
  </>;
}
