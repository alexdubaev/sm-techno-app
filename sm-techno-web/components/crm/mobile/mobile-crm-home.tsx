'use client';

import { ChevronRight, Clock, MessageCircle, MessageSquareCheck, Plus, RefreshCw, SlidersHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useAuth } from '@/components/auth-provider';
import { CrmSectionNav } from '@/components/crm/crm-section-nav';
import type { RequestRecord } from '@/components/requests/request-board';
import { readObservedRequest } from '@/components/supply/supply-api';
import { requestJsonWithInit } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';

type Listing = { requests: RequestRecord[]; can_create: boolean };
type UpdateEvent = { kind: 'message' | 'answer'; request: RequestRecord; target: number | 'answer' | 'unread' };
type DeadlineEvent = { kind: 'deadline'; request: RequestRecord; at: Date };
type AttentionEvent = UpdateEvent | DeadlineEvent;

const filters = [
  { value: 'all', label: 'Все' },
  { value: 'message', label: 'Сообщения' },
  { value: 'answer', label: 'Ответы' },
  { value: 'deadline', label: 'Сроки' },
] as const;
const eventIcons = { message: MessageCircle, answer: MessageSquareCheck, deadline: Clock };
const surface = 'app-surface rounded-[20px] border border-[var(--border-color)] bg-white';
const control = 'app-action-button app-action-button--secondary';

function parseDate(value: string) {
  const date = new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(date.valueOf()) ? null : date;
}

function getEvents(requests: RequestRecord[], companyId: string, userId: number, isObserver: boolean): AttentionEvent[] {
  const updates: UpdateEvent[] = [];
  const deadlines: DeadlineEvent[] = [];
  for (const request of requests) {
    const unread = isObserver
      ? (request.personal_message_count ?? 0) - readObservedRequest(companyId, userId, request.id)
      : request.unread_count ?? 0;
    if (unread > 0) updates.push({
      kind: 'message', request,
      target: isObserver ? 'unread' : request.first_unread_message_id ?? 'unread',
    });
    if (request.supply_status === 'answered') {
      updates.push({ kind: 'answer', request, target: 'answer' });
    } else if (request.due_at) {
      const dueAt = parseDate(request.due_at);
      if (dueAt) deadlines.push({ kind: 'deadline', request, at: dueAt });
    }
  }
  deadlines.sort((a, b) => Number(a.at) - Number(b.at));
  return [...updates, ...deadlines];
}

export function MobileCrmHome({ companyId }: { companyId: string }) {
  const { company, isObserver, user } = useAuth();
  const [listing, setListing] = useState<Listing>();
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(true);
  const [revision, setRevision] = useState(0);
  const [showFilters, setShowFilters] = useState(false);
  const [filter, setFilter] = useState<(typeof filters)[number]['value']>('all');

  useEffect(() => {
    const controller = new AbortController();
    void requestJsonWithInit<Listing>('/api/requests', {
      headers: { 'X-Company-Id': companyId }, signal: controller.signal,
    }, 'Не удалось загрузить события CRM.').then((result) => {
      if (!controller.signal.aborted) setListing(result);
    }, (failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Не удалось загрузить события CRM.');
    }).finally(() => {
      if (!controller.signal.aborted) setRefreshing(false);
    });
    return () => controller.abort();
  }, [companyId, revision]);

  const events = getEvents(listing?.requests ?? [], companyId, user.id, isObserver)
    .filter((entry) => filter === 'all' || entry.kind === filter);
  const dateFormat = new Intl.DateTimeFormat('ru-RU', {
    timeZone: company?.timezone ?? 'Europe/Moscow', dateStyle: 'short',
  });
  const timeFormat = new Intl.DateTimeFormat('ru-RU', {
    timeZone: company?.timezone ?? 'Europe/Moscow', hour: '2-digit', minute: '2-digit',
  });
  const today = dateFormat.format(new Date());
  const createHref = withCompanyContext('/requests?new=1&from=crm', companyId);
  const canCreate = !isObserver && listing?.can_create;

  function refresh() {
    setError('');
    setRefreshing(true);
    setRevision((value) => value + 1);
  }

  return <div className="mx-auto flex min-h-[calc(100svh-11rem)] w-full max-w-xl flex-col gap-3">
    <header className={`${surface} grid gap-3 p-3`}>
      <div className="flex items-center justify-between gap-2">
        <h1 className="px-1 text-[1.65rem] font-extrabold leading-tight">CRM</h1>
        <div className="flex gap-2">
          <button type="button" className={`${control} size-11 !px-0`} aria-label="Обновить события" disabled={refreshing} onClick={refresh}>
            <RefreshCw className="size-5" aria-hidden="true" />
          </button>
          {canCreate && <Link href={createHref} className="app-action-button size-11 !px-0" aria-label="Новая заявка">
            <Plus className="size-5" aria-hidden="true" />
          </Link>}
          <button type="button" className={`${control} size-11 !px-0`} aria-label="Фильтры событий"
            aria-expanded={showFilters} aria-controls="crm-attention-filters"
            onClick={() => setShowFilters((value) => !value)}>
            <SlidersHorizontal className="size-5" aria-hidden="true" />
          </button>
        </div>
      </div>
      <CrmSectionNav />
    </header>

    <section className={`${surface} flex-1 p-3`} aria-labelledby="crm-attention-title" aria-busy={refreshing}>
      <h2 id="crm-attention-title" className="px-1 text-[1.38rem] font-extrabold leading-tight">Требуют внимания</h2>
      <div id="crm-attention-filters" hidden={!showFilters}>
        <fieldset className="mt-3 flex flex-wrap gap-1.5" aria-label="Тип события">
          {filters.map(({ value, label }) => <button key={value} type="button" aria-pressed={filter === value}
            className={`${filter === value ? 'app-action-button' : control} !px-2.5 !text-xs`}
            onClick={() => setFilter(value)}>{label}</button>)}
        </fieldset>
      </div>
      {error && <p role="alert" className="mt-3 px-1 text-sm">{error}</p>}
      {!listing && refreshing && <output className="mt-3 block px-1 text-sm">Загрузка событий…</output>}
      {listing && !events.length && <output className="mt-3 block px-1 text-sm text-[var(--text-secondary)]">
        {filter === 'all' ? 'Нет событий, требующих внимания.' : 'Нет событий этого типа.'}
      </output>}
      {!!events.length && <ul className="mt-3 grid gap-2">
        {events.map((entry) => {
          const { request, kind } = entry;
          const Icon = eventIcons[kind];
          const params = new URLSearchParams({ request: String(request.id), tab: kind === 'deadline' ? 'card' : 'chat' });
          if (kind !== 'deadline') params.set('message', String(entry.target));
          params.set('from', 'crm');
          let label = kind === 'message' ? 'Новое сообщение' : 'Ответ готов';
          if (kind === 'deadline') {
            const date = dateFormat.format(entry.at);
            const time = timeFormat.format(entry.at);
            label = date === today ? `Ответить до ${time}` : `Ответить до ${date}, ${time}`;
          }
          return <li key={`${request.id}:${kind}`}>
            <Link href={withCompanyContext(`/requests?${params}`, companyId)}
              className="flex min-h-[4rem] items-center gap-2.5 rounded-[var(--app-control-radius)] border border-[var(--glass-edge,var(--border-color))] bg-[var(--glass-control,var(--panel-muted))] p-2.5 focus-visible:outline-2 focus-visible:outline-offset-2">
              <span className={`grid size-10 shrink-0 place-items-center rounded-[var(--app-control-radius)] border border-[var(--glass-edge,var(--border-color))] ${kind === 'message' ? 'bg-[var(--glass-selected,#fff4d7)]' : 'bg-white/35'}`}>
                <Icon className="size-5" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm leading-tight font-bold">{label}</span>
                <span className="block truncate text-[13px] text-[var(--text-secondary)]">
                  № {request.id} · {request.title || request.client_name || request.contact_name}
                </span>
              </span>
              {kind === 'message' && <span className="size-2 shrink-0 rounded-full bg-[var(--brand-yellow)]" aria-hidden="true" />}
              <ChevronRight className="size-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
            </Link>
          </li>;
        })}
      </ul>}
    </section>
    {canCreate && <Link href={createHref} className="app-action-button !min-h-12 gap-2 !text-base">
      <Plus className="size-5" aria-hidden="true" /> Создать заявку
    </Link>}
  </div>;
}
