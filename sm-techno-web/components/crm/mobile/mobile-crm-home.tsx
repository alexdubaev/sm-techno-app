'use client';

import { AlarmClock, ChevronRight, Clock, MessageCircle, MessageSquareCheck, RefreshCw, SlidersHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState, type RefObject } from 'react';

import { useAuth } from '@/components/auth-provider';
import { ActionQueuePanel } from '@/components/crm/action-queue/action-queue-panel';
import { CrmFab } from '@/components/crm/crm-fab';
import type { RequestRecord } from '@/components/requests/request-board';
import { dueView, managerStatus, sortByUrgency, urgencyRank } from '@/components/requests/request-status';
import { readObservedRequest } from '@/components/supply/supply-api';
import { requestJsonWithInit } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';

type Listing = { requests: RequestRecord[]; can_create: boolean };
type EventKind = 'overdue' | 'answer' | 'message' | 'soon';
type AttentionEvent = { kind: EventKind; request: RequestRecord; unread: number; label: string };
type FilterValue = 'all' | 'message' | 'answer' | 'deadline';

const filters: { value: FilterValue; label: string }[] = [
  { value: 'all', label: 'Все' },
  { value: 'message', label: 'Сообщения' },
  { value: 'answer', label: 'Ответы' },
  { value: 'deadline', label: 'Сроки' },
];
const filterOf: Record<EventKind, FilterValue> = { overdue: 'deadline', soon: 'deadline', answer: 'answer', message: 'message' };
const eventIcons = { overdue: AlarmClock, soon: Clock, message: MessageCircle, answer: MessageSquareCheck };
const eventBadges: Record<EventKind, string> = {
  overdue: 'crm-badge--overdue', soon: 'crm-badge--due', answer: 'crm-badge--ready', message: '',
};
// Ранг срочности (request-status.ts) → событие строки. Ранг 4 внимания не требует.
const kindOfRank: Partial<Record<number, EventKind>> = { 0: 'overdue', 1: 'answer', 2: 'message', 3: 'soon' };
const control = 'app-action-button app-action-button--secondary';

function messagesLabel(count: number) {
  if (count <= 1) return 'Новое сообщение';
  const tail = count % 100;
  const last = count % 10;
  const word = tail >= 11 && tail <= 14 ? 'новых сообщений'
    : last === 1 ? 'новое сообщение'
      : last >= 2 && last <= 4 ? 'новых сообщения' : 'новых сообщений';
  return `${count} ${word}`;
}

/** Одна строка на заявку: её самое срочное событие, порядок из sortByUrgency. */
function getEvents(requests: RequestRecord[], companyId: string, userId: number, isObserver: boolean, now: Date): AttentionEvent[] {
  const counted = requests.map((request) => ({
    ...request,
    unread_count: isObserver
      ? Math.max(0, (request.personal_message_count ?? 0) - readObservedRequest(companyId, userId, request.id))
      : request.unread_count ?? 0,
  }));
  const events: AttentionEvent[] = [];
  for (const request of sortByUrgency(counted, now)) {
    const kind = kindOfRank[urgencyRank(request, now)];
    if (!kind) continue;
    const unread = request.unread_count;
    const due = dueView(request.due_at, request.supply_status === 'answered', now);
    const label = kind === 'answer' ? managerStatus(request).label : kind === 'message' ? messagesLabel(unread) : due?.label ?? '';
    events.push({ kind, request, unread, label });
  }
  return events;
}

function eventHref(event: AttentionEvent, companyId: string, isObserver: boolean) {
  const { kind, request } = event;
  const deadline = kind === 'overdue' || kind === 'soon';
  const params = new URLSearchParams({ request: String(request.id), tab: deadline ? 'card' : 'chat' });
  if (kind === 'answer') params.set('message', 'answer');
  if (kind === 'message') {
    params.set('message', String(isObserver ? 'unread' : request.first_unread_message_id ?? 'unread'));
  }
  params.set('from', 'crm');
  return withCompanyContext(`/requests?${params}`, companyId);
}

const FAB_GAP = 8;

/**
 * Плавающая кнопка отходит в сторону (прячется), пока под ней оказываются кнопки карточек «Требует действия»,
 * чтобы не перекрывать их. Над остальным содержимым она видна как прежде.
 */
function useFabOverActions(root: RefObject<HTMLElement | null>, enabled: boolean) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const element = root.current;
    if (!enabled || !element) return;
    let frame = 0;
    function check() {
      frame = 0;
      const box = element?.querySelector('.crm-fab')?.getBoundingClientRect();
      if (!element || !box || !box.width) {
        setOver(false);
        return;
      }
      const rows = Array.from(element.querySelectorAll('[data-action-row]'), (row) => row.getBoundingClientRect());
      setOver(rows.some((row) => row.width > 0
        && row.bottom > box.top - FAB_GAP && row.top < box.bottom + FAB_GAP
        && row.right > box.left - FAB_GAP && row.left < box.right + FAB_GAP));
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(check);
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(element);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
    };
  }, [root, enabled]);
  return enabled && over;
}

export function MobileCrmHome({ companyId }: { companyId: string }) {
  const { company, isObserver, user } = useAuth();
  const [listing, setListing] = useState<Listing>();
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(true);
  const [revision, setRevision] = useState(0);
  const [showFilters, setShowFilters] = useState(false);
  const [filter, setFilter] = useState<FilterValue>('all');
  // Менеджер видит только свои заявки; admin и наблюдатель — все заявки компании.
  const path = company?.role === 'manager' ? '/api/requests?mine=true' : '/api/requests';

  useEffect(() => {
    const controller = new AbortController();
    void requestJsonWithInit<Listing>(path, {
      headers: { 'X-Company-Id': companyId }, signal: controller.signal,
    }, 'Не удалось загрузить события CRM.').then((result) => {
      if (!controller.signal.aborted) setListing(result);
    }, (failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Не удалось загрузить события CRM.');
    }).finally(() => {
      if (!controller.signal.aborted) setRefreshing(false);
    });
    return () => controller.abort();
  }, [companyId, path, revision]);

  const events = getEvents(listing?.requests ?? [], companyId, user.id, isObserver, new Date())
    .filter((entry) => filter === 'all' || filterOf[entry.kind] === filter);
  const createHref = withCompanyContext('/requests?new=1&from=crm', companyId);
  const canCreate = !isObserver && listing?.can_create;
  const homeRef = useRef<HTMLDivElement>(null);
  const fabAside = useFabOverActions(homeRef, Boolean(canCreate));

  function refresh() {
    setError('');
    setRefreshing(true);
    setRevision((value) => value + 1);
  }

  return <div ref={homeRef} className={`crm-request-ui mx-auto flex min-h-[calc(100svh-11rem)] w-full min-w-0 max-w-xl flex-col gap-3 ${canCreate ? 'pb-20' : ''}`}>
    <ActionQueuePanel companyId={companyId} />
    <section className="crm-panel min-w-0 flex-1 p-3" aria-labelledby="crm-attention-title" aria-busy={refreshing}>
      <div className="flex items-center justify-between gap-2">
        <h1 id="crm-attention-title" className="min-w-0 px-1 text-[1.38rem] font-extrabold leading-tight">Требуют внимания</h1>
        <div className="flex shrink-0 gap-2">
          <button type="button" className={`${control} size-11 !px-0`} aria-label="Обновить события" disabled={refreshing} onClick={refresh}>
            <RefreshCw className="size-5" aria-hidden="true" />
          </button>
          <button type="button" className={`${control} size-11 !px-0`} aria-label="Фильтры событий"
            aria-expanded={showFilters} aria-controls="crm-attention-filters"
            onClick={() => setShowFilters((value) => !value)}>
            <SlidersHorizontal className="size-5" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div id="crm-attention-filters" hidden={!showFilters}>
        <fieldset className="crm-control mt-3 flex flex-wrap gap-1.5 p-2" aria-label="Тип события">
          {filters.map(({ value, label }) => <button key={value} type="button" aria-pressed={filter === value}
            className={`${filter === value ? 'app-action-button' : control} !min-h-11 !px-3 !text-sm`}
            onClick={() => setFilter(value)}>{label}</button>)}
        </fieldset>
      </div>
      {error && <p role="alert" className="mt-3 px-1 text-sm">{error}</p>}
      {!listing && refreshing && <output className="mt-3 block px-1 text-sm">Загрузка событий…</output>}
      {listing && !events.length && <output className="crm-control mt-3 block p-4 text-sm text-[var(--text-secondary)]">
        {filter === 'all' ? 'Нет событий, требующих внимания.' : 'Нет событий этого типа.'}
      </output>}
      {!!events.length && <ul className="mt-3 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
        {events.map((entry) => {
          const { request, kind, unread, label } = entry;
          const Icon = eventIcons[kind];
          const subject = request.title || request.client_name || request.contact_name;
          return <li key={request.id} className="min-w-0">
            <Link href={eventHref(entry, companyId, isObserver)}
              className="crm-control flex min-h-[4rem] min-w-0 items-center gap-2.5 p-2.5">
              <span className={`crm-badge grid size-10 shrink-0 place-items-center rounded-[var(--app-control-radius)] ${eventBadges[kind]}`}>
                <Icon className="size-5" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm leading-tight font-bold">{label}</span>
                <span className="block truncate text-[13px] text-[var(--text-secondary)]">
                  № {request.id}{subject ? ` · ${subject}` : ''}
                </span>
              </span>
              {kind !== 'message' && unread > 0 && <span className="crm-badge shrink-0 rounded-full px-2 text-xs font-bold"
                aria-label={`Непрочитанных: ${unread}`}>{unread}</span>}
              <ChevronRight className="size-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
            </Link>
          </li>;
        })}
      </ul>}
    </section>
    {canCreate && <div data-aside={fabAside || undefined}
      className={`transition-[opacity,visibility] duration-150 motion-reduce:transition-none ${fabAside ? 'invisible opacity-0' : ''}`}>
      <CrmFab href={createHref} label="Новая заявка" />
    </div>}
  </div>;
}
