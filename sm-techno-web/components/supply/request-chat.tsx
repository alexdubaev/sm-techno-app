'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type SubmitEvent } from 'react';
import { createPortal } from 'react-dom';
import { Camera, Paperclip, Send } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { ApiRequestError, downloadApiFile } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';
import {
  markObservedRequest, readObservedRequest, supplyDate, supplyRequest, type ChatMessage, type Scope, type Thread,
} from './supply-api';

import { MobileChatAttachment, MobileFileList, MobileSupplySummary } from './mobile-request-chat';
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
const FILE_TYPES = '.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.pdf,.doc,.docx,.odt,.xls,.xlsx,.ods,.csv,.txt';
const BYTE_LIMIT = 1024 * 1024;

function Composer({ mode, companyId, url, sent, close, compact = false, fileOnly = false }: {
  mode: Mode; companyId: string; url: string; sent: () => void; close?: () => void; compact?: boolean; fileOnly?: boolean;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [text, setText] = useState('');
  const [due, setDue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const operation = useRef<string>(null);
  const submitting = useRef(false);

  function pick(picked: FileList | null) {
    if (!picked?.length) return;
    const updated = [...files, ...Array.from(picked)];
    if (updated.length > 5 || updated.some((file) => file.size > 8 * BYTE_LIMIT)
        || updated.reduce((sum, file) => sum + file.size, 0) > 24 * BYTE_LIMIT) {
      setError('До 5 файлов, 8 МБ на файл, 24 МБ за отправку.');
      return;
    }
    setError('');
    setFiles(updated);
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    if (!files.length && (fileOnly || (mode !== 'handoff' && !text.trim()))) {
      setError(fileOnly ? 'Приложите хотя бы один файл.' : 'Добавьте текст или файл.');
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError('');
    operation.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    try {
      const form = new FormData();
      form.set('operation_key', operation.current);
      form.set('body', text);
      if (mode === 'handoff' && due) form.set('due_at', new Date(due).toISOString());
      for (const file of files) form.append('files', file);
      await supplyRequest(companyId, `${url}/${mode}`, { method: 'POST', body: form });
      operation.current = null;
      setText('');
      setDue('');
      setFiles([]);
      sent();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось отправить.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <form className={compact ? "grid grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-2" : "crm-panel grid gap-3 p-3"} onSubmit={(event) => void submit(event)}>
    <label className={compact ? "col-start-2 row-start-1" : "grid gap-1 text-sm font-medium"}>
      <span className={compact ? 'sr-only' : undefined}>{mode === 'messages' ? 'Сообщение' : mode === 'handoff' ? 'Комментарий (необязательно)' : 'Итоговый ответ'}</span>
      <textarea className={compact ? `${FIELD} block max-h-32 resize-y text-[16px]!` : FIELD} placeholder={compact ? "Сообщение…" : undefined} value={text} onChange={(event) => setText(event.target.value)} maxLength={4000} rows={compact ? 1 : 3} disabled={busy} />
    </label>
    {mode === 'handoff' && <label className="grid min-w-0 max-w-xs gap-1 text-sm font-medium">
      Срок ответа (необязательно)
      <input type="datetime-local" value={due} onChange={(event) => setDue(event.target.value)} className={FIELD} disabled={busy} />
    </label>}
    <div className={compact ? "col-start-1 row-start-1 flex gap-1" : "flex flex-wrap gap-2"}>
      <label className={compact ? `${BUTTON} relative w-11 p-0 focus-within:ring-2` : BUTTON}>
        {compact ? <><Paperclip className="size-5" aria-hidden /><span className="sr-only">Прикрепить файлы</span></> : 'Прикрепить файлы'}
        <input type="file" className="sr-only" multiple accept={FILE_TYPES} disabled={busy} onChange={(event) => {
          pick(event.currentTarget.files);
          event.currentTarget.value = '';
        }} />
      </label>
      <label className={compact ? `${BUTTON} relative w-11 p-0 focus-within:ring-2` : `${BUTTON} sm:hidden!`}>
        {compact ? <><Camera className="size-5" aria-hidden /><span className="sr-only">Снять фото</span></> : 'Снять фото'}
        <input type="file" className="sr-only" accept="image/*" capture="environment" disabled={busy} onChange={(event) => {
          pick(event.currentTarget.files);
          event.currentTarget.value = '';
        }} />
      </label>
    </div>
    {!compact && <p className="text-xs text-[var(--text-secondary)]">Фото, PDF, документы и таблицы. До 5 файлов, 8 МБ на файл, 24 МБ за отправку.</p>}
    {!!files.length && <ul className={`col-span-full grid gap-1 text-sm ${compact ? 'max-h-24 overflow-y-auto' : ''}`}>{files.map((file, index) =>
      <li key={index} className="crm-control flex min-w-0 items-center justify-between gap-2 px-2">
        <span className="break-all">{file.name}</span>
        <button className="min-h-11 px-2 font-medium" type="button" disabled={busy} aria-label={`Убрать ${file.name}`}
          onClick={() => setFiles((existing) => existing.filter((_, position) => position !== index))}>Убрать</button>
      </li>)}
    </ul>}
    {error && <p className="col-span-full text-sm text-red-600" role="alert">{error}</p>}
    <div className={compact ? "col-start-3 row-start-1" : "flex flex-wrap gap-2"}>
      <button className={compact ? `${PRIMARY} w-11 p-0` : PRIMARY} type="submit" disabled={busy}
        aria-label={compact ? MODE_LABELS[mode] : undefined} aria-busy={busy}>
        {compact ? <Send className="size-5" aria-hidden /> : busy ? 'Отправляем…' : fileOnly ? 'Загрузить файл' : MODE_LABELS[mode]}
      </button>
      {close && <button className={BUTTON} type="button" onClick={close} disabled={busy}>Отмена</button>}
    </div>
  </form>;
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
  return <RequestConversation key={`${companyId}:${scope}:${requestId}:${user?.id ?? ''}`} {...props}
    actorId={user?.id} supplierUserId={company?.role === 'supplier' ? user?.id : undefined} />;
}

function RequestConversation({
  companyId, requestId, scope, reload, onAccessLost, mobileTab, messageId, creatorUserId, creatorName, summaryTarget, actorId, supplierUserId,
}: RequestChatProps & { actorId?: number; supplierUserId?: number }) {
  const url = `/api/${scope}/${requestId}`;
  const [snapshot, setSnapshot] = useState<{
    thread: Thread;
    older?: { messages: ChatMessage[]; before: number | null };
  }>();
  const { thread, older } = snapshot ?? {};
  const [mode, setMode] = useState<Mode>('messages');
  const [error, setError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [claiming, setClaiming] = useState(false);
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

  const indexedMessages = new Map<number, ChatMessage>();
  for (const message of [...older?.messages ?? [], ...thread?.messages ?? []]) indexedMessages.set(message.id, message);
  const messages = [...indexedMessages.values()].sort((first, second) => first.id - second.id);
  const before = older ? older.before : thread?.before;
  const viewingChat = !mobileTab || mobileTab === 'chat';
  const chatLink = viewingChat ? messageId : undefined;
  const incoming = messages.filter((message) => message.actor_user_id !== actorId);
  const finalAnswer = messages.findLast((message) => message.kind === 'answer');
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
  const automaticHistory = !!summaryTarget || desktopFilesOpen || mobileTab === 'files' || mobileTab === 'card' || targetNeedsHistory;
  const loadingHistory = !!thread && !!before && !historyError && (automaticHistory || requestedBefore === before);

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

  function sent() {
    if (!mounted.current || revoked.current) return;
    if (viewingChat) scrollAfterSend.current = last;
    setMode('messages');
    setFilesComposer(false);
    refresh();
    reload();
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

  const claimButton = thread?.can_claim && <button className={`${PRIMARY} justify-self-start`} type="button" disabled={claiming}
    onClick={() => void claim()}>Взять в работу</button>;
  const handoffButton = thread?.can_handoff && <button className={`${PRIMARY} justify-self-start`} type="button"
    onClick={() => setMode('handoff')}>Отправить в снабжение</button>;
  const closeForm = () => setMode('messages');

  const assigneeUserId = scope === 'supply' && thread?.can_chat ? supplierUserId : undefined;
  const summary = thread && <MobileSupplySummary thread={thread} messages={messages} creatorUserId={creatorUserId}
    creatorName={creatorName} assigneeUserId={assigneeUserId} loading={loadingHistory} />;

  const targetMissing = chatLink !== undefined && !loadingHistory && !historyError && !targetFound;
  function authorRole(item: ChatMessage) {
    if (item.actor_user_id === creatorUserId) return ' · Создатель заявки';
    if (item.actor_user_id === supplierUserId || item.actor_user_id === finalAnswer?.actor_user_id) return ' · Снабжение';
    return '';
  }

  if (unavailable) return <p role="alert">Заявка недоступна.</p>;

  if (mobileTab) return <section ref={section} aria-label={mobileTab === 'card' ? 'Сведения о снабжении'
    : mobileTab === 'files' ? 'Файлы заявки' : 'Переписка со снабжением'}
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
      {claimButton}
      {mode === 'handoff' && thread.can_handoff
        ? <Composer mode="handoff" companyId={companyId} url={url} sent={sent} close={closeForm} />
        : handoffButton}
    </>}
    {thread && mobileTab === 'files' && <>
      <MobileFileList companyId={companyId} messages={messages} url={url} download={download} loading={loadingHistory} complete={!before} />
      {thread.can_chat && (filesComposer
        ? <Composer fileOnly mode="messages" companyId={companyId} url={url} sent={sent} close={() => setFilesComposer(false)} />
        : <button type="button" className={`${BUTTON} w-full gap-2`} onClick={() => setFilesComposer(true)}>
          <Paperclip className="size-5" aria-hidden /> Добавить файл
        </button>)}
    </>}
    {thread && mobileTab === 'chat' && <>
      {thread.supply?.due_at && <p className="crm-badge crm-badge--due w-fit rounded-xl px-3 py-1.5 text-sm font-medium">
        Ответить до <time>{supplyDate(thread.supply.due_at)}</time>
      </p>}
      {!thread.supply && <p className="text-sm text-[var(--text-secondary)]">Заявка ещё не передана в снабжение.</p>}
      {thread.can_handoff && (mode === 'handoff'
        ? <Composer mode="handoff" companyId={companyId} url={url} sent={sent} close={closeForm} />
        : handoffButton)}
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
      {claimButton}
      {mode === 'answer' && thread.can_answer ? <div className="crm-panel grid gap-2 p-3">
        <h2 className="font-semibold">Итоговый ответ</h2>
        <Composer mode="answer" companyId={companyId} url={url} sent={sent} close={closeForm} />
      </div> : <>
        {thread.can_answer && <button className={`${BUTTON} justify-self-start`} type="button" onClick={() => setMode('answer')}>
          Подготовить итоговый ответ
        </button>}
        {thread.can_chat && <div ref={composer} className="crm-panel crm-sticky sticky bottom-1 z-10 p-2">
          <Composer compact mode="messages" companyId={companyId} url={url} sent={sent} />
        </div>}
      </>}
      <div ref={chatEnd} />
    </>}
  </section>;

  return <section ref={section} className="crm-panel grid min-w-0 gap-4 p-4">
    {summaryTarget && summary && createPortal(summary, summaryTarget)}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Переписка со снабжением</h2>
      <button className={BUTTON} type="button" onClick={() => { setError(''); refresh(); }}>Обновить</button>
    </div>
    {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
    {historyError && <div className="flex flex-wrap items-center gap-2 text-sm text-red-600" role="alert">
      {historyError}
      <button className={BUTTON} type="button" onClick={retryHistory}>Повторить</button>
    </div>}
    {!thread && !error && <output className="text-sm">Загружаем переписку…</output>}
    {thread && !thread.supply && !summaryTarget && <p className="text-sm text-[var(--text-secondary)]">Заявка ещё не передана в снабжение.</p>}
    {thread?.supply && !summaryTarget && <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--text-secondary)]">
      {thread.supply.due_at && <span>Ответить до <time dateTime={thread.supply.due_at}>{supplyDate(thread.supply.due_at)}</time></span>}
      {thread.supply.assignee_name && <span>Исполнитель: {thread.supply.assignee_name}</span>}
      {thread.supply.answered_at && <span>Ответ отправлен</span>}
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
    {thread?.can_claim && <button className={`${PRIMARY} justify-self-start`} type="button" disabled={claiming}
      onClick={() => void claim()}>Взять в работу</button>}
    {mode === 'messages' && <>
      {thread?.can_handoff && <button className={`${PRIMARY} justify-self-start`} type="button" onClick={() => setMode('handoff')}>Отправить в снабжение</button>}
      {thread?.can_chat && <Composer mode="messages" companyId={companyId} url={url} sent={sent} />}
      {thread?.can_answer && <button className={`${BUTTON} justify-self-start`} type="button" onClick={() => setMode('answer')}>Подготовить ответ</button>}
    </>}
    {mode !== 'messages' && (mode === 'handoff' ? thread?.can_handoff : thread?.can_answer) &&
      <Composer key={mode} mode={mode} companyId={companyId} url={url} sent={sent} close={() => setMode('messages')} />}
  </section>;
}
