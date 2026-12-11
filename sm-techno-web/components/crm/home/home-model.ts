// Расчёт чисел главной CRM. Чистые функции: экраны только показывают результат.
import type { AttentionEvent } from '@/components/crm/home/attention-events';
import type { ActionItem, ActionQueue, CrmHomeSummary } from '@/lib/types';

export type Segment = 'overdue' | 'today' | 'answers' | 'invoice' | 'other';
export const SEGMENTS: Segment[] = ['overdue', 'today', 'answers', 'invoice', 'other'];
export const SEGMENT_LABELS: Record<Segment, string> = {
  overdue: 'Просрочено', today: 'Сегодня', answers: 'Ответы и сообщения', invoice: 'Выставить счёт', other: 'Остальное',
};

export type PlanRow =
  | { type: 'queue'; key: string; tier: 0 | 1 | 2; segment: Segment; item: ActionItem }
  | { type: 'event'; key: string; tier: 0 | 1 | 2; segment: Segment; event: AttentionEvent };

function queueRow(item: ActionItem): PlanRow {
  if (item.overdue) return { type: 'queue', key: `q:${item.key}`, tier: 0, segment: 'overdue', item };
  if (item.bucket === 'accepted_no_invoice') return { type: 'queue', key: `q:${item.key}`, tier: item.urgent ? 1 : 2, segment: 'invoice', item };
  if (item.urgent) return { type: 'queue', key: `q:${item.key}`, tier: 1, segment: 'today', item };
  return { type: 'queue', key: `q:${item.key}`, tier: 2, segment: 'other', item };
}

function eventRow(event: AttentionEvent): PlanRow {
  const key = `e:${event.request.id}`;
  if (event.kind === 'overdue') return { type: 'event', key, tier: 0, segment: 'overdue', event };
  if (event.kind === 'soon') return { type: 'event', key, tier: 1, segment: 'today', event };
  return { type: 'event', key, tier: event.kind === 'answer' ? 1 : 2, segment: 'answers', event };
}

/** Одна лента: сначала просрочено, затем срок сегодня, затем остальное. Внутри уровня очередь идёт раньше заявок, порядок сервера сохраняется. */
export function buildPlan(items: ActionItem[], events: AttentionEvent[]): PlanRow[] {
  const rows = [...items.map(queueRow), ...events.map(eventRow)];
  return rows.map((row, index) => ({ row, index }))
    .sort((a, b) => a.row.tier - b.row.tier || a.index - b.index)
    .map(({ row }) => row);
}

export function segmentCounts(rows: PlanRow[]): Record<Segment, number> {
  const counts: Record<Segment, number> = { overdue: 0, today: 0, answers: 0, invoice: 0, other: 0 };
  for (const row of rows) counts[row.segment] += 1;
  return counts;
}

export type Tiles = {
  overdue: { total: number | null; reminders: number | null; offers: number | null; requests: number };
  today: { total: number | null; done: number | null; calls: number | null; reminders: number | null; offersSent: number | null };
  requests: { total: number | null; answers: number; messages: number };
  offers: { amount: number | null; count: number; accepted: number };
};

/** Число, которого нет (запрос не прошёл или ещё грузится), остаётся null и на экране показывается как «—». */
export function computeTiles(queue: ActionQueue | null, events: AttentionEvent[] | null, summary: CrmHomeSummary | null): Tiles {
  const items = queue?.items ?? [];
  const overdueOffers = queue ? items.filter((item) => item.overdue).length : null;
  const dueToday = items.filter((item) => item.urgent && !item.overdue).length;
  const distinct = new Map<number, number>();
  for (const item of items) if (item.offer) distinct.set(item.offer.id, item.offer.total_amount);
  const today = summary?.today;
  const overdueRequests = events?.filter((event) => event.kind === 'overdue').length ?? 0;
  const answers = events?.filter((event) => event.kind === 'answer').length ?? 0;
  const messages = events?.filter((event) => event.kind === 'message').length ?? 0;
  return {
    overdue: {
      total: today && overdueOffers !== null ? overdueOffers + today.reminders_overdue + overdueRequests : null,
      reminders: today ? today.reminders_overdue : null,
      offers: overdueOffers,
      requests: overdueRequests,
    },
    today: {
      total: today && queue ? today.done + dueToday + today.reminders_due : null,
      done: today ? today.done : null,
      calls: today?.calls ?? null,
      reminders: today?.reminders_done ?? null,
      offersSent: today?.offers_sent ?? null,
    },
    requests: { total: events ? answers + messages : null, answers, messages },
    offers: {
      amount: queue ? [...distinct.values()].reduce((sum, value) => sum + (Number(value) || 0), 0) : null,
      count: distinct.size,
      accepted: queue?.counts.accepted_no_invoice ?? 0,
    },
  };
}

const NBSP = ' ';

/** «1,8 млн ₽» от миллиона, иначе «245 000 ₽». */
export function formatMoneyShort(value: number) {
  const rounded = Math.round(value);
  if (Math.abs(rounded) >= 1_000_000) {
    return `${(rounded / 1_000_000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}${NBSP}млн${NBSP}₽`;
  }
  return `${rounded.toLocaleString('ru-RU')}${NBSP}₽`;
}

const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
export const weekdayShort = (date: string) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? '';

/** «четверг 11 декабря» по Москве. */
export function moscowDateTitle(now: Date) {
  const parts = new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Europe/Moscow', weekday: 'long', day: 'numeric', month: 'long',
  }).formatToParts(now);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')} ${part('month')}`;
}

export function moscowMonth(now: Date) {
  return new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', month: 'long' }).format(now);
}

export function moscowMonthRange(now: Date) {
  const iso = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  return { start: `${iso.slice(0, 8)}01`, end: iso };
}
