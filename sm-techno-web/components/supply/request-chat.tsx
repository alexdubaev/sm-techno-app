'use client';

import { useCallback, useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useAuth } from '@/components/auth-provider';
import { ApiRequestError, downloadApiFile } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';
import {
  markObservedRequest, readObservedRequest, supplyDate, supplyRequest, type ChatMessage, type Scope, type Thread,
} from './supply-api';

type Mode = 'handoff' | 'messages' | 'answer';
const MODE_LABELS = {
  handoff: 'Отправить в снабжение',
  messages: 'Отправить сообщение',
  answer: 'Отправить менеджеру',
};
const FIELD = 'min-h-11 w-full rounded-lg border border-[var(--border-color)] bg-transparent px-3 py-2 text-sm';
const BUTTON = 'inline-flex min-h-11 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-color)] px-3 py-2 text-sm font-semibold disabled:cursor-default disabled:opacity-60';
const PRIMARY = `${BUTTON} bg-[var(--brand-yellow,#f7cf4a)] text-slate-950`;
const FILE_TYPES = '.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.pdf,.doc,.docx,.odt,.xls,.xlsx,.ods,.csv,.txt';
const BYTE_LIMIT = 1024 * 1024;

function Composer({ mode, companyId, url, sent, close }: {
  mode: Mode; companyId: string; url: string; sent: () => void; close?: () => void;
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
    if (!files.length && (mode !== 'messages' || !text.trim())) {
      setError(mode === 'messages' ? 'Добавьте текст или файл.' : 'Приложите хотя бы один файл.');
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError('');
    operation.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const form = new FormData();
    form.set('operation_key', operation.current);
    form.set('body', text);
    if (mode === 'handoff' && due) form.set('due_at', new Date(due).toISOString());
    for (const file of files) form.append('files', file);
    try {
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

  return <form className="grid gap-3" onSubmit={(event) => void submit(event)}>
    <label className="grid gap-1 text-sm font-medium">
      {mode === 'messages' ? 'Сообщение' : 'Пояснение'}
      <textarea className={FIELD} value={text} onChange={(event) => setText(event.target.value)} maxLength={4000} rows={3} disabled={busy} />
    </label>
    {mode === 'handoff' && <label className="grid min-w-0 max-w-xs gap-1 text-sm font-medium">
      Ответить до (местное время)
      <input type="datetime-local" value={due} onChange={(event) => setDue(event.target.value)} className={FIELD} disabled={busy} />
    </label>}
    <div className="flex flex-wrap gap-2">
      <label className={BUTTON}>
        Прикрепить файлы
        <input type="file" className="sr-only" multiple accept={FILE_TYPES} disabled={busy} onChange={(event) => {
          pick(event.currentTarget.files);
          event.currentTarget.value = '';
        }} />
      </label>
      <label className={`${BUTTON} sm:hidden`}>
        Снять фото
        <input type="file" className="sr-only" accept="image/*" capture="environment" disabled={busy} onChange={(event) => {
          pick(event.currentTarget.files);
          event.currentTarget.value = '';
        }} />
      </label>
    </div>
    <p className="text-xs text-[var(--text-secondary)]">Фото, PDF, документы и таблицы. До 5 файлов, 8 МБ на файл, 24 МБ за отправку.</p>
    {!!files.length && <ul className="grid gap-1 text-sm">{files.map((file, index) =>
      <li key={index} className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-[var(--border-color)] px-2">
        <span className="break-all">{file.name}</span>
        <button className="min-h-11 px-2 font-medium" type="button" disabled={busy} aria-label={`Убрать ${file.name}`}
          onClick={() => setFiles((existing) => existing.filter((_, position) => position !== index))}>Убрать</button>
      </li>)}
    </ul>}
    {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={PRIMARY} type="submit" disabled={busy}>{busy ? 'Отправляем…' : MODE_LABELS[mode]}</button>
      {close && <button className={BUTTON} type="button" onClick={close} disabled={busy}>Отмена</button>}
    </div>
  </form>;
}

export function RequestChat({ companyId, requestId, scope, reload }: {
  companyId: string; requestId: number; scope: Scope; reload: () => void;
}) {
  const { user } = useAuth();
  const url = `/api/${scope}/${requestId}`;
  const [result, setResult] = useState<{ url: string; thread: Thread }>();
  const [older, setOlder] = useState<{ messages: ChatMessage[]; before: number | null }>();
  const [mode, setMode] = useState<Mode>('messages');
  const [error, setError] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [revision, setRevision] = useState(0);
  const markedThrough = useRef(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const thread = result?.url === url ? result.thread : undefined;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      if (document.visibilityState === 'hidden') return;
      try {
        const data = await supplyRequest<Thread>(companyId, `${url}/messages`, { signal: controller.signal });
        if (!controller.signal.aborted) setResult({ url, thread: data });
      } catch (issue) {
        if (!controller.signal.aborted) {
          if (issue instanceof ApiRequestError && [401, 403, 404].includes(issue.status)) setResult(undefined);
          setError(issue instanceof Error ? issue.message : 'Не удалось открыть переписку.');
        }
      }
    }
    void load();
    const interval = window.setInterval(() => void load(), 15_000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [companyId, url, revision]);

  const last = thread?.messages.at(-1)?.id ?? 0;
  const canReadMark = thread?.can_read_mark;
  const personalCount = thread?.personal_message_count ?? 0;
  useEffect(() => {
    if (!last || !user?.id || last <= markedThrough.current) return;
    const controller = new AbortController();
    if (!canReadMark) {
      if (personalCount > readObservedRequest(companyId, user.id, requestId)) {
        markObservedRequest(companyId, user.id, requestId, personalCount);
        reload();
      }
      markedThrough.current = last;
      return;
    }
    void supplyRequest(companyId, `${url}/messages/read`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message_id: last }), signal: controller.signal,
    }).then(() => {
      if (controller.signal.aborted) return;
      markedThrough.current = last;
      reload();
    }).catch(() => undefined);
    return () => controller.abort();
  }, [companyId, url, last, requestId, canReadMark, personalCount, user?.id, reload]);

  async function claim() {
    setClaiming(true);
    setError('');
    try {
      await supplyRequest(companyId, `${url}/claim`, { method: 'POST' });
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось взять заявку.');
    } finally {
      setClaiming(false);
      refresh();
      reload();
    }
  }

  const before = older ? older.before : thread?.before;
  async function loadEarlier() {
    if (!before || loadingOlder) return;
    setLoadingOlder(true);
    setError('');
    try {
      const earlier = await supplyRequest<Thread>(companyId, `${url}/messages?before=${before}`);
      setOlder({ messages: [...earlier.messages, ...older?.messages ?? []], before: earlier.before });
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось загрузить сообщения.');
    } finally {
      setLoadingOlder(false);
    }
  }

  function sent() {
    setMode('messages');
    refresh();
    reload();
  }

  async function download(fileId: number, filename: string) {
    setError('');
    try {
      await downloadApiFile(withCompanyContext(`${url}/files/${fileId}`, companyId), 'Не удалось скачать файл.', filename);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось скачать файл.');
    }
  }

  const messages = new Map<number, ChatMessage>();
  for (const message of [...older?.messages ?? [], ...thread?.messages ?? []]) messages.set(message.id, message);

  return <section className="grid min-w-0 gap-4 rounded-xl border border-[var(--border-color)] p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Переписка со снабжением</h2>
      <button className={BUTTON} type="button" onClick={() => { setError(''); refresh(); }}>Обновить</button>
    </div>
    {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
    {!thread && !error && <output className="text-sm">Загружаем переписку…</output>}
    {thread && !thread.supply && <p className="text-sm text-[var(--text-secondary)]">Заявка ещё не передана в снабжение.</p>}
    {thread?.supply && <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--text-secondary)]">
      {thread.supply.due_at && <span>Ответить до <time dateTime={thread.supply.due_at}>{supplyDate(thread.supply.due_at)}</time></span>}
      {thread.supply.assignee_name && <span>Исполнитель: {thread.supply.assignee_name}</span>}
      {thread.supply.answered_at && <span>Ответ отправлен</span>}
    </div>}
    {before && <button className={`${BUTTON} justify-self-start`} type="button" disabled={loadingOlder}
      onClick={() => void loadEarlier()}>Загрузить предыдущие сообщения</button>}
    {thread?.supply && !!messages.size && <ol className="grid gap-3">
      {[...messages.values()].map((item) => <li key={item.id} className={`grid min-w-0 max-w-xl gap-2 rounded-xl border p-3 ${item.actor_user_id === user?.id ? 'ml-auto border-[var(--brand-yellow,#f7cf4a)]' : 'mr-auto border-[var(--border-color)]'}`}>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
          <strong className="break-all">{item.actor_name}</strong>
          <time className="text-xs text-[var(--text-secondary)]" dateTime={`${item.created_at}Z`}>{supplyDate(item.created_at)}</time>
        </div>
        {item.kind === 'handoff' && <p className="text-sm font-medium">Передача в снабжение</p>}
        {item.kind === 'answer' && <p className="text-sm font-medium">Ответ снабжения</p>}
        {item.body && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{item.body}</p>}
        {item.files.map((file) => <button key={file.id} className={`${BUTTON} max-w-full justify-self-start break-all text-left`} type="button"
          onClick={() => void download(file.id, file.filename)}>{file.filename} · Скачать</button>)}
      </li>)}
    </ol>}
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
