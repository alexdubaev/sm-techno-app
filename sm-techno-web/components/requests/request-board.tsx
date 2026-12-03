'use client';

import Link from 'next/link';
import { SubmitEvent, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Building2, ChevronLeft, ChevronRight, CircleCheck, ClipboardList, Clock, MessageCircle, Package, UsersRound } from 'lucide-react';
import { MobileRequestHeader, mobileRequestPanel, mobileRequestTab, requestMessageId, type MobileRequestTab } from './mobile-request-header';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/components/auth-provider';
import { readObservedRequest, supplyDate } from '@/components/supply/supply-api';
import { requestJsonWithInit } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';

type Stage = { id: number; name: string };
type Client = { id: number; name: string; phone: string | null; contact_person: string | null };
type BoardEvent = { id: number; kind: string; body: string; actor_name: string; created_at: string };
export type RequestRecord = {
  id: number;
  creator_user_id: number;
  creator_name: string;
  stage_id: number;
  client_id: number | null;
  client_name: string | null;
  contact_name: string;
  contact_phone: string;
  title: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  archive_reason: string | null;
  can_write: boolean;
  can_delete: boolean;
  supply_status?: 'pending' | 'claimed' | 'answered' | null;
  due_at?: string | null;
  first_unread_message_id?: number | null;
  unread_count?: number;
  personal_message_count?: number;
};
type Listing = { requests: RequestRecord[]; can_create: boolean; can_manage_stages: boolean };
type Detail = { request: RequestRecord; events: BoardEvent[] };
export type RequestSlotProps = { request: RequestRecord; reload: () => void; mobileTab?: MobileRequestTab; messageId?: number };
type BoardProps = {
  renderChat?: (props: RequestSlotProps) => ReactNode;
  renderDeal?: (props: RequestSlotProps) => ReactNode;
};

const field = 'w-full min-h-11 rounded-lg border border-[var(--border-color)] bg-[var(--surface,#fff)] px-3 py-2 text-sm';
const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--border-color)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const primary = `${button} bg-[var(--brand-yellow,#f7cf4a)] text-slate-950`;
const panel = 'rounded-xl border border-[var(--border-color)] bg-[var(--surface,#fff)] p-4';
const link = 'font-semibold text-blue-700 underline decoration-transparent hover:decoration-current';
const labels: Record<string, string> = {
  created: 'Создана заявка', stage_changed: 'Изменён этап', client_linked: 'Привязан клиент',
  archived: 'В архиве', transferred: 'Передана в снабжение', claimed: 'Принята в работу',
  answered: 'Получен ответ снабжения', deal_created: 'Создана сделка',
};

function api<T>(path = '', method = 'GET', body?: object, signal?: AbortSignal) {
  return requestJsonWithInit<T>(`/api/requests${path}`, {
    method, signal,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  }, 'Не удалось выполнить операцию с заявкой.');
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Не удалось выполнить операцию с заявкой.';
}

function useData<T>(path: string | null, revision: number, poll = false) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    function load() {
      if (path === null || document.visibilityState === 'hidden') return;
      void api<T>(path, 'GET', undefined, controller.signal).then(
        (data) => { if (!controller.signal.aborted) setResult({ path, data }); },
        (error: unknown) => { if (!controller.signal.aborted) setResult({ path, error: message(error) }); },
      );
    }
    load();
    const interval = poll ? window.setInterval(load, 15_000) : undefined;
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [path, revision, poll]);
  return result?.path === path ? result : undefined;
}

function requestPath(requestId: number) {
  return `/requests?request=${requestId}`;
}

function ClientPicker({ value, onChange }: { value: Client | null; onChange: (client: Client | null) => void }) {
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState<string | null>(null);
  const clients = useData<{ clients: Client[] }>(submitted === null || value ? null : `/clients?q=${encodeURIComponent(submitted)}`, 0);
  if (value) return <div className="flex items-center justify-between gap-2 rounded-lg border p-3 text-sm">
    <span><strong>Клиент</strong> {value.name}</span>
    <button className={button} type="button" onClick={() => onChange(null)}>Сбросить выбор</button>
  </div>;
  return <div className="grid gap-2">
    <label className="grid gap-1 text-sm font-medium">
      Клиент CRM
      <input className={field} value={query} maxLength={160} onChange={(event) => setQuery(event.target.value)} />
    </label>
    <button className={`${button} justify-self-start`} type="button" onClick={() => setSubmitted(query.trim())}>Найти клиента</button>
    {clients?.error && <p role="alert">{clients.error}</p>}
    {clients?.data && (clients.data.clients.length ? <ul className="grid max-h-48 gap-1 overflow-auto rounded-lg border p-1">
      {clients.data.clients.map((client) => <li key={client.id}>
        <button className="min-h-11 w-full rounded-md px-2 text-left text-sm hover:bg-slate-100 hover:text-slate-950" type="button"
          onClick={() => onChange(client)}>{client.name}{client.phone ? ` · ${client.phone}` : ''}</button>
      </li>)}
    </ul> : <p className="text-sm">Клиенты не найдены.</p>)}
  </div>;
}

function CreateForm({ prefilled, onCreated, onClose }: {
  prefilled: Client | null; onCreated: (record: RequestRecord) => void; onClose: () => void;
}) {
  const [client, setClient] = useState(prefilled);
  const [contact, setContact] = useState(prefilled?.contact_person || prefilled?.name || '');
  const [phone, setPhone] = useState(prefilled?.phone || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const operationKey = useRef<string>(null);
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    operationKey.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    setBusy(true);
    setError('');
    try {
      const result = await api<{ request: RequestRecord }>('', 'POST', {
        client_id: client?.id ?? null,
        contact_name: contact,
        contact_phone: phone,
        title: data.get('title'),
        operation_key: operationKey.current,
      });
      onCreated(result.request);
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  return <form className={`${panel} grid max-w-2xl gap-3`} onSubmit={(event) => void submit(event)}>
    <h2 className="font-semibold">Новая заявка</h2>
    <label className="grid gap-1 text-sm font-medium">Тема
      <input className={field} name="title" maxLength={200} />
    </label>
    <ClientPicker value={client} onChange={(selected) => {
      setClient(selected);
      if (!contact) setContact(selected?.contact_person || selected?.name || '');
      if (!phone) setPhone(selected?.phone || '');
    }} />
    <label className="grid gap-1 text-sm font-medium">Имя контакта
      <input className={field} value={contact} onChange={(event) => setContact(event.target.value)} required maxLength={160} />
    </label>
    <label className="grid gap-1 text-sm font-medium">Телефон
      <input className={field} type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} required maxLength={60} />
    </label>
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={primary} type="submit" disabled={busy}>Создать заявку</button>
      <button className={button} type="button" onClick={onClose}>Отмена</button>
    </div>
  </form>;
}

function StageSettings({ stages, reload }: { stages: Stage[]; reload: () => void }) {
  const [editing, setEditing] = useState<Stage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const name = new FormData(form).get('name');
    setBusy(true);
    setError('');
    try {
      await api(editing ? `/stages/${editing.id}` : '/stages', editing ? 'PATCH' : 'POST', { name });
      form.reset();
      setEditing(null);
      reload();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  return <details className={panel}>
    <summary className="cursor-pointer font-semibold">Настроить этапы</summary>
    <ul className="mt-2 grid max-w-xl gap-1">
      {stages.map((stage) => <li key={stage.id} className="flex items-center justify-between gap-2 text-sm">
        {stage.name}
        <button className={button} type="button" onClick={() => setEditing(stage)}>Переименовать</button>
      </li>)}
    </ul>
    <form className="mt-3 grid max-w-xl gap-2" onSubmit={(event) => void submit(event)}>
      <label className="grid gap-1 text-sm font-medium">{editing ? 'Новое название этапа' : 'Название нового этапа'}
        <input key={editing?.id ?? 'new'} className={field} name="name" defaultValue={editing?.name} required maxLength={160} />
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} type="submit" disabled={busy}>{editing ? 'Сохранить название' : 'Добавить этап'}</button>
        {editing && <button className={button} type="button" onClick={() => setEditing(null)}>Отмена</button>}
      </div>
    </form>
  </details>;
}

function RequestDetail({ detail, stages, companyId, reload, onDeleted, renderChat, renderDeal, backPath, backLabel, query, tab, messageId, unread }: {
  backPath: string; backLabel: string; query: string; tab: MobileRequestTab; messageId?: number; unread?: number;
  detail: Detail; stages: Stage[]; companyId: string; reload: () => void; onDeleted: () => void;
} & BoardProps) {
  const { request, events } = detail;
  const [client, setClient] = useState<Client | null>(null);
  const [action, setAction] = useState<'move' | 'archive' | 'client' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function mutate(path: string, method: string, payload?: object) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await api(`/${request.id}${path}`, method, payload);
      setAction(null);
      if (method === 'DELETE') onDeleted();
      else reload();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  const stage = stages.find((stage) => stage.id === request.stage_id)?.name;
  const cardOnly = tab === 'card' ? 'grid' : 'hidden md:grid';
  return <article className="grid min-w-0 content-start gap-3 md:rounded-xl md:border md:border-[var(--border-color)] md:bg-[var(--surface,#fff)] md:p-4">
    <MobileRequestHeader companyId={companyId} route="/requests" requestId={request.id} title={request.title || request.contact_name}
      client={request.client_name} phone={request.contact_phone} backPath={backPath} backLabel={backLabel}
      tab={tab} query={query} unread={unread} />
    <div className="hidden md:block">
      <Link href={withCompanyContext(backPath, companyId)} className={link}>{backLabel}</Link>
      <h2 className="mt-2 text-xl font-bold [overflow-wrap:anywhere]">{request.title || request.contact_name}</h2>
      <p className="text-sm text-[var(--text-secondary)]">Заявка №{request.id} · {request.creator_name} · {stage}</p>
    </div>
    <div className={`${cardOnly} min-w-0 gap-3`}>
      <dl className={`grid gap-2 p-3 text-sm md:border-0 md:p-0 ${mobileRequestPanel}`}>
        {stage && <div className="flex items-center justify-between gap-2 md:hidden">
          <dt className="font-semibold">Этап заявки</dt><dd className="text-right font-medium">{stage}</dd>
        </div>}
        <div><dt className="font-semibold">Контакт</dt><dd className="[overflow-wrap:anywhere]">{request.contact_name} · {request.contact_phone}</dd></div>
        {request.client_name && <div><dt className="font-semibold">Клиент</dt><dd className="[overflow-wrap:anywhere]">{request.client_name}</dd></div>}
        {request.archive_reason && <div><dt className="font-semibold">Причина архивации</dt><dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{request.archive_reason}</dd></div>}
      </dl>
      {(request.can_write || request.can_delete) && <div className="flex flex-wrap gap-2">
        {request.can_write && <>
          <button className={button} type="button" onClick={() => setAction('move')}>Переместить</button>
          {!request.client_id && <button className={button} type="button" onClick={() => setAction('client')}>Привязать клиента</button>}
          <button className={button} type="button" onClick={() => setAction('archive')}>В архив</button>
        </>}
        {request.can_delete && <button className={`${button} text-red-700`} type="button" onClick={() => setAction('delete')}>Удалить</button>}
      </div>}
      {action && <form className="grid max-w-lg gap-2" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        if (action === 'move') void mutate('/stage', 'PATCH', { stage_id: Number(data.get('stage')) });
        if (action === 'archive') void mutate('/archive', 'POST', { reason: data.get('reason') });
        if (action === 'client' && client) void mutate('/client', 'PATCH', { client_id: client.id });
        if (action === 'delete') void mutate('?confirm=true', 'DELETE');
      }}>
        {action === 'move' && <label className="grid gap-1 text-sm font-medium">Новый этап
          <select className={field} name="stage" defaultValue={request.stage_id}>{stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.name}</option>)}</select>
        </label>}
        {action === 'archive' && <label className="grid gap-1 text-sm font-medium">Причина архивации
          <textarea className={field} name="reason" required maxLength={2000} />
        </label>}
        {action === 'client' && <ClientPicker value={client} onChange={setClient} />}
        {action === 'delete' && <p className="text-sm">Удалить заявку №{request.id} вместе с историей и перепиской?</p>}
        <div className="flex flex-wrap gap-2">
          <button className={button} type="submit" disabled={busy || (action === 'client' && !client)}>{action === 'delete' ? 'Подтвердить удаление' : 'Подтвердить'}</button>
          <button className={button} type="button" onClick={() => setAction(null)}>Отмена</button>
        </div>
      </form>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {renderDeal?.({ request, reload })}
    </div>
    {renderChat?.({ request, reload, mobileTab: tab, messageId })}
    <section className={cardOnly}>
      <h3 className="font-semibold">История</h3>
      <ol className="mt-2 grid gap-2 text-sm">
        {events.map((event) => <li key={event.id} className="border-l-2 border-[var(--border-color)] pl-3">
          <p><strong>{labels[event.kind] ?? 'Изменение заявки'}</strong>{event.body && <span className="whitespace-pre-wrap [overflow-wrap:anywhere]"> · {event.body}</span>}</p>
          <p className="text-[var(--text-secondary)]">{event.actor_name} · <time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString('ru-RU')}</time></p>
        </li>)}
      </ol>
    </section>
  </article>;
}

function RequestCard({ request, companyId, boardStage }: { request: RequestRecord; companyId: string; boardStage?: number }) {
  const title = request.title || request.contact_name;
  const unread = request.unread_count ?? 0;
  const href = withCompanyContext(`${requestPath(request.id)}${boardStage ? `&stage=${boardStage}` : ''}`, companyId);
  return <li>
    <Link href={href} className={`${mobileRequestPanel} block min-h-11 p-4 text-sm hover:border-blue-500 md:rounded-xl`}>
      <span className="flex items-start justify-between gap-2 md:hidden">
        <strong className="text-base [overflow-wrap:anywhere]">№{request.id} · {title}</strong>
        {unread > 0 && <span aria-label={`Непрочитанные · ${unread}`} className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-100 px-2 py-1 text-xs font-semibold text-blue-950">
          <MessageCircle size={15} aria-hidden="true" /> {unread}
        </span>}
      </span>
      <span className="mt-1 flex items-start gap-2 text-[var(--text-secondary)] [overflow-wrap:anywhere] md:hidden">
        <Building2 size={16} className="shrink-0" aria-hidden="true" /> {request.client_name || request.contact_name}
      </span>
      <span className="hidden font-semibold [overflow-wrap:anywhere] md:block">{title}</span>
      <span className="mt-1 hidden text-xs text-[var(--text-secondary)] [overflow-wrap:anywhere] md:block">№{request.id} · {request.contact_name} · {request.creator_name}</span>
      {unread > 0 && <span className="mt-2 hidden rounded-md bg-blue-100 px-2 py-1 text-xs font-semibold text-blue-950 md:inline-block">Непрочитанные · {unread}</span>}
      {request.supply_status === 'answered' ? <span className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-emerald-100 px-2 py-1 text-xs font-semibold text-emerald-950 md:hidden">
        <CircleCheck size={15} aria-hidden="true" /> Ответ готов
      </span> : request.due_at && <span className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-950 md:hidden">
        <Clock size={15} aria-hidden="true" /> Ответ до <time dateTime={request.due_at}>{supplyDate(request.due_at)}</time>
      </span>}
    </Link>
  </li>;
}

export function RequestBoard(props: BoardProps) {
  const { companyId } = useAuth();
  return companyId ? <CompanyBoard key={companyId} companyId={companyId} {...props} /> : null;
}

function CompanyBoard({ companyId, ...slots }: BoardProps & { companyId: string }) {
  const { company, user } = useAuth();
  const params = useSearchParams();
  const router = useRouter();
  const requestId = params.get('request');
  const clientId = params.get('client');
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const createFromLink = params.get('new') === '1';
  const fromCrm = params.get('from') === 'crm';
  const [create, setCreate] = useState(false);
  const showCreate = create || createFromLink;
  const [view, setView] = useState<'active' | 'archived' | 'answers'>('active');
  const [mine, setMine] = useState(false);
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [selectedStage, setSelectedStage] = useState<number>();
  const stages = useData<{ stages: Stage[] }>('/stages', revision);
  const search = new URLSearchParams({ archived: String(view === 'archived'), mine: String(mine || view === 'answers'), q: submittedQuery });
  const listing = useData<Listing>(`?${search}`, revision, requestId === null);
  const detail = useData<Detail>(requestId === null ? null : `/${encodeURIComponent(requestId)}`, revision);
  const client = useData<{ clients: Client[] }>(
    clientId && listing?.data?.can_create ? `/clients?client_id=${encodeURIComponent(clientId)}` : null, revision,
  );
  const items = (listing?.data?.requests ?? []).map((item) => {
    if (company?.role !== 'observer' || !user?.id || item.personal_message_count === undefined) return item;
    const viewed = readObservedRequest(companyId, user.id, item.id);
    return { ...item, unread_count: Math.max(0, item.personal_message_count - viewed) };
  });
  const visible = view === 'answers' ? items.filter((item) => item.supply_status === 'answered') : items;
  const columns = stages?.data?.stages ?? [];
  const stageIndex = Math.max(0, columns.findIndex(({ id }) => id === (selectedStage ?? Number(params.get('stage')))));
  const currentStage = columns[stageIndex];
  const boardStage = params.get('stage');
  const boardPath = boardStage ? `/requests?stage=${encodeURIComponent(boardStage)}` : '/requests';
  const backPath = fromCrm ? '/crm' : boardPath;
  const backLabel = fromCrm ? 'К ближайшим событиям' : 'К доске заявок';
  const tab = mobileRequestTab(params.get('tab'));
  return <section aria-labelledby={requestId === null ? 'requests-heading' : undefined} data-mobile-request-detail={requestId !== null ? '' : undefined}
    className={`mx-auto grid w-full max-w-[90rem] min-w-0 content-start gap-3 sm:px-6 md:gap-4 md:py-6 ${requestId === null ? 'px-1 py-2' : 'pb-4'}`}>
    <header className={`flex-wrap items-center justify-between gap-2 ${requestId !== null ? 'hidden md:flex' : 'flex'}`}>
      <h1 id="requests-heading" className="text-2xl font-bold">Заявки</h1>
      <div className="flex flex-wrap items-center gap-2">
        <button className={button} type="button" onClick={reload}>Обновить</button>
        {listing?.data?.can_create && requestId === null && !showCreate && !clientId &&
          <button className={primary} type="button" onClick={() => setCreate(true)}>Новая заявка</button>}
      </div>
    </header>
    {requestId === null && <nav aria-label="Разделы CRM" className={`${mobileRequestPanel} grid grid-flow-col auto-cols-fr gap-1 p-2 text-center text-xs font-semibold md:hidden`}>
      <Link href={withCompanyContext('/crm', companyId)} className="grid min-h-12 place-items-center rounded-lg border border-[var(--border-color)] p-1">CRM</Link>
      <Link href={withCompanyContext('/crm?view=clients', companyId)} className="grid min-h-12 place-items-center rounded-lg border border-[var(--border-color)] p-1"><UsersRound size={17} aria-hidden="true" />Клиенты</Link>
      <span aria-current="page" className="grid min-h-12 place-items-center rounded-lg bg-[var(--brand-dark,#102342)] p-1 text-white"><ClipboardList size={17} aria-hidden="true" />Заявки</span>
      {company?.role === 'admin' && <Link href={withCompanyContext('/supply', companyId)} className="grid min-h-12 place-items-center rounded-lg border border-[var(--border-color)] p-1"><Package size={17} aria-hidden="true" />Снабжение</Link>}
    </nav>}
    {(listing?.error || stages?.error) && <p role="alert" className="text-red-600">{listing?.error || stages?.error}</p>}
    {requestId !== null ? (
      detail?.data ? <RequestDetail key={requestId} detail={detail.data} stages={columns} companyId={companyId}
        reload={reload} onDeleted={() => { reload(); router.replace(withCompanyContext(backPath, companyId)); }}
        backPath={backPath} backLabel={backLabel} query={params.toString()} tab={tab} messageId={requestMessageId(params.get('message'))}
        unread={items.find((item) => item.id === detail.data?.request.id)?.unread_count} {...slots} />
        : detail?.error ? <div className={panel}><p role="alert">{detail.error}</p><Link className={link} href={withCompanyContext(backPath, companyId)}>{backLabel}</Link></div>
        : <output>Загрузка заявки…</output>
    ) : <>
      {client?.error && <p role="alert" className="text-red-600">{client.error}</p>}
      {listing?.data?.can_create && (showCreate || (clientId && (client?.data || client?.error))) &&
        <CreateForm key={clientId ?? 'new'} prefilled={client?.data?.clients[0] ?? null}
          onCreated={(record) => {
            reload();
            setCreate(false);
            router.replace(withCompanyContext(`${requestPath(record.id)}${fromCrm ? '&from=crm' : ''}`, companyId));
          }}
          onClose={() => {
            setCreate(false);
            if (clientId || createFromLink) router.replace(withCompanyContext(backPath, companyId));
          }} />}
      {listing?.data?.can_manage_stages && <StageSettings stages={columns} reload={reload} />}
      <form className={`${panel} flex flex-wrap items-end gap-3`} onSubmit={(event) => {
        event.preventDefault();
        setSubmittedQuery(query);
      }}>
        <label className="grid flex-auto gap-1 text-sm font-medium">Поиск заявок
          <input className={field} value={query} maxLength={200} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <button className={button} type="submit">Найти</button>
        <label className="grid gap-1 text-sm font-medium">Подборка
          <select className={field} value={view} onChange={(event) => setView(event.target.value as typeof view)}>
            <option value="active">Активные</option><option value="archived">Архив</option><option value="answers">Ответы снабжения</option>
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={mine || view === 'answers'} disabled={view === 'answers'} onChange={(event) => setMine(event.target.checked)} />
          Только мои
        </label>
      </form>
      {view === 'active' ? <>
        {currentStage && <div className={`${mobileRequestPanel} grid grid-cols-[auto_1fr_auto] items-center gap-2 p-2 md:hidden`}>
          <button type="button" className={button} aria-label="Предыдущий этап" disabled={stageIndex === 0}
            onClick={() => setSelectedStage(columns[stageIndex - 1].id)}><ChevronLeft size={20} aria-hidden="true" /></button>
          <p aria-live="polite" className="text-center font-bold [overflow-wrap:anywhere]">
            {currentStage.name} · {visible.filter((item) => item.stage_id === currentStage.id).length}
          </p>
          <button type="button" className={button} aria-label="Следующий этап" disabled={stageIndex === columns.length - 1}
            onClick={() => setSelectedStage(columns[stageIndex + 1].id)}><ChevronRight size={20} aria-hidden="true" /></button>
        </div>}
        <div className="md:flex md:gap-3 md:overflow-x-auto md:pb-2">
          {columns.map((stage) => {
            const cards = visible.filter((item) => item.stage_id === stage.id);
            return <section key={stage.id} className={`${currentStage?.id !== stage.id ? 'hidden md:block' : ''} min-w-0 md:w-72 md:shrink-0`}>
              <h2 className="mb-2 hidden font-semibold md:block [overflow-wrap:anywhere]">{stage.name} <span className="text-sm text-[var(--text-secondary)]">{cards.length}</span></h2>
              <ul className="grid gap-2">{cards.map((item) => <RequestCard key={item.id} request={item} companyId={companyId} boardStage={stage.id} />)}</ul>
              {!cards.length && listing?.data && <p className="text-sm text-[var(--text-secondary)]">Нет заявок</p>}
            </section>;
          })}
        </div>
      </> : <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {visible.map((item) => <RequestCard key={item.id} request={item} companyId={companyId} />)}
      </ul>}
      {!listing?.data && !listing?.error && <output>Загрузка заявок…</output>}
      {view !== 'active' && listing?.data && !visible.length && <p className="text-sm text-[var(--text-secondary)]">Нет заявок</p>}
    </>}
  </section>;
}

export default RequestBoard;
