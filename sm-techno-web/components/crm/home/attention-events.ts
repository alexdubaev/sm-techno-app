// События заявок для главной CRM: общие для телефонной ленты «Требуют внимания» и новой главной.
import type { RequestRecord } from '@/components/requests/request-board';
import { dueView, managerStatus, sortByUrgency, urgencyRank } from '@/components/requests/request-status';
import { readObservedRequest } from '@/components/supply/supply-api';
import { withCompanyContext } from '@/lib/company-context';

import { plural } from './plural';

export type EventKind = 'overdue' | 'answer' | 'message' | 'soon';
export type AttentionEvent = { kind: EventKind; request: RequestRecord; unread: number; label: string };

// Ранг срочности (request-status.ts) → событие строки. Ранг 4 внимания не требует.
const kindOfRank: Partial<Record<number, EventKind>> = { 0: 'overdue', 1: 'answer', 2: 'message', 3: 'soon' };

export function messagesLabel(count: number) {
  if (count <= 1) return 'Новое сообщение';
  return `${count} ${plural(count, ['новое сообщение', 'новых сообщения', 'новых сообщений'])}`;
}

/** Одна строка на заявку: её самое срочное событие, порядок из sortByUrgency. */
export function getEvents(requests: RequestRecord[], companyId: string, userId: number, isObserver: boolean, now: Date): AttentionEvent[] {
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

export function eventHref(event: AttentionEvent, companyId: string, isObserver: boolean) {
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
