// Единственный источник подписей статусов снабжения, сроков ответа и порядка срочности.
// Чистые функции: экраны заявок, «Требуют внимания» и очередь снабжения берут подписи только отсюда.

export type SupplyKey = 'none' | 'pending' | 'claimed' | 'answered';
export type StatusTone = 'neutral' | 'waiting' | 'progress' | 'ready' | 'muted';
export type StatusView = { key: SupplyKey | 'answer_ready' | 'answer_seen'; label: string; tone: StatusTone };
export type DueView = { tone: 'overdue' | 'soon' | 'normal'; label: string; title: string } | null;

type SentKey = Exclude<SupplyKey, 'none'>;

export type RequestLike = {
  id: number;
  supply_status?: SupplyKey | null;
  answer_unread?: boolean;
  unread_count?: number;
  due_at?: string | null;
  activity_at?: string | null;
  updated_at?: string | null;
};

export type SupplyLike = {
  id: number;
  supply_status: SentKey;
  due_at?: string | null;
  sent_at?: string | null;
  answered_at?: string | null;
};

const HOUR = 3_600_000;

/** Дата сервера: наивные значения (`utc_now()`) — это UTC. */
export function parseServerDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function sentKey(value: SupplyKey | null | undefined): SupplyKey {
  return value === 'pending' || value === 'claimed' || value === 'answered' ? value : 'none';
}

export function managerStatus(r: {
  supply_status?: SupplyKey | null;
  assignee_name?: string | null;
  answer_unread?: boolean;
}): StatusView {
  const key = sentKey(r.supply_status);
  if (key === 'pending') return { key, label: 'Ждёт снабжения', tone: 'waiting' };
  if (key === 'claimed') {
    return { key, label: r.assignee_name ? `В работе · ${r.assignee_name}` : 'В работе', tone: 'progress' };
  }
  if (key === 'answered') {
    return r.answer_unread
      ? { key: 'answer_ready', label: 'Ответ готов', tone: 'ready' }
      : { key: 'answer_seen', label: 'Ответ получен', tone: 'muted' };
  }
  return { key: 'none', label: 'Не передана', tone: 'neutral' };
}

export function supplyStatus(
  c: { supply_status: SentKey; assignee_name?: string | null; assignee_user_id?: number | null },
  currentUserId?: number,
): StatusView {
  if (c.supply_status === 'pending') return { key: 'pending', label: 'Свободная', tone: 'waiting' };
  if (c.supply_status === 'answered') return { key: 'answered', label: 'Отвечено', tone: 'muted' };
  const mine = currentUserId !== undefined && c.assignee_user_id === currentUserId;
  const who = mine ? 'у меня' : c.assignee_name;
  return { key: 'claimed', label: who ? `В работе · ${who}` : 'В работе', tone: 'progress' };
}

const two = (value: number) => String(value).padStart(2, '0');

function shortDate(date: Date) {
  return `${two(date.getDate())}.${two(date.getMonth() + 1)}, ${two(date.getHours())}:${two(date.getMinutes())}`;
}

function fullDate(date: Date) {
  return `${two(date.getDate())}.${two(date.getMonth() + 1)}.${date.getFullYear()}, ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** «Просрочено на 5 ч», «Осталось 3 ч», «до 05.12, 12:00». После ответа срок не показывается. */
export function dueView(due_at: string | null | undefined, answered: boolean, now: Date = new Date()): DueView {
  const due = parseServerDate(due_at);
  if (!due || answered) return null;
  const title = `Срок ответа: ${fullDate(due)}`;
  const left = due.getTime() - now.getTime();
  if (left <= 0) {
    const late = Math.max(1, Math.floor(-left / HOUR));
    const label = late >= 24 ? `Просрочено на ${Math.floor(late / 24)} д` : `Просрочено на ${late} ч`;
    return { tone: 'overdue', label, title };
  }
  if (left < 24 * HOUR) {
    const label = left < HOUR ? `Осталось ${Math.max(1, Math.floor(left / 60_000))} мин` : `Осталось ${Math.floor(left / HOUR)} ч`;
    return { tone: 'soon', label, title };
  }
  return { tone: 'normal', label: `до ${shortDate(due)}`, title };
}

function time(value: string | null | undefined, fallback: number) {
  return parseServerDate(value)?.getTime() ?? fallback;
}

/**
 * 0 — просрочено без ответа; 1 — ответ готов; 2 — есть непрочитанные;
 * 3 — срок меньше суток; 4 — остальное.
 */
export function urgencyRank(r: RequestLike, now: Date = new Date()): number {
  const answered = sentKey(r.supply_status) === 'answered';
  const due = dueView(r.due_at, answered, now);
  if (due?.tone === 'overdue') return 0;
  if (answered && r.answer_unread) return 1;
  if ((r.unread_count ?? 0) > 0) return 2;
  if (due?.tone === 'soon') return 3;
  return 4;
}

export function sortByUrgency<T extends RequestLike>(items: T[], now: Date = new Date()): T[] {
  return items
    .map((item) => ({ item, rank: urgencyRank(item, now) }))
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (a.rank === 0 || a.rank === 3) {
        const byDue = time(a.item.due_at, Infinity) - time(b.item.due_at, Infinity);
        if (byDue) return byDue;
      }
      const activity = (r: RequestLike) => time(r.activity_at ?? r.updated_at, 0);
      return activity(b.item) - activity(a.item) || b.item.id - a.item.id;
    })
    .map(({ item }) => item);
}

/** Неотвеченные: по сроку (без срока в конце), затем свежие передачи. Отвеченные: последние ответы сверху. */
export function sortSupplyQueue<T extends SupplyLike>(items: T[], now: Date = new Date()): T[] {
  void now;
  return [...items].sort((a, b) => {
    const answeredA = a.supply_status === 'answered';
    const answeredB = b.supply_status === 'answered';
    if (answeredA !== answeredB) return answeredA ? 1 : -1;
    if (answeredA) return time(b.answered_at, 0) - time(a.answered_at, 0) || b.id - a.id;
    const byDue = time(a.due_at, Infinity) - time(b.due_at, Infinity);
    if (byDue && Number.isFinite(byDue)) return byDue;
    if (byDue) return Number.isFinite(time(a.due_at, Infinity)) ? -1 : 1;
    return time(b.sent_at, 0) - time(a.sent_at, 0) || b.id - a.id;
  });
}
