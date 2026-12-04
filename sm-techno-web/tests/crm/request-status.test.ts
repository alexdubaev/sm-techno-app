import { describe, expect, it } from 'vitest';

import {
  dueView,
  managerStatus,
  sortByUrgency,
  sortSupplyQueue,
  supplyStatus,
  urgencyRank,
} from '@/components/requests/request-status';

const now = new Date('2026-12-04T09:00:00Z');
const hours = (value: number) => new Date(now.getTime() + value * 3_600_000).toISOString();

describe('словарь статусов снабжения', () => {
  it('подписи менеджера', () => {
    expect(managerStatus({ supply_status: null })).toMatchObject({ key: 'none', label: 'Не передана' });
    expect(managerStatus({})).toMatchObject({ key: 'none', label: 'Не передана' });
    expect(managerStatus({ supply_status: 'pending' })).toMatchObject({ key: 'pending', label: 'Ждёт снабжения', tone: 'waiting' });
    expect(managerStatus({ supply_status: 'claimed', assignee_name: 'Иван' }))
      .toMatchObject({ key: 'claimed', label: 'В работе · Иван', tone: 'progress' });
    expect(managerStatus({ supply_status: 'answered', answer_unread: true }))
      .toMatchObject({ key: 'answer_ready', label: 'Ответ готов', tone: 'ready' });
    expect(managerStatus({ supply_status: 'answered', answer_unread: false }))
      .toMatchObject({ key: 'answer_seen', label: 'Ответ получен' });
  });

  it('подписи снабжения и «у меня» для своей заявки', () => {
    expect(supplyStatus({ supply_status: 'pending' }, 7)).toMatchObject({ key: 'pending', label: 'Свободная' });
    expect(supplyStatus({ supply_status: 'claimed', assignee_name: 'Пётр', assignee_user_id: 3 }, 7).label)
      .toBe('В работе · Пётр');
    expect(supplyStatus({ supply_status: 'claimed', assignee_name: 'Пётр', assignee_user_id: 7 }, 7).label)
      .toBe('В работе · у меня');
    expect(supplyStatus({ supply_status: 'answered', assignee_user_id: 7 }, 7)).toMatchObject({ key: 'answered', label: 'Отвечено' });
  });
});

describe('срок ответа', () => {
  it('просрочка в часах и днях', () => {
    expect(dueView(hours(-5), false, now)).toMatchObject({ tone: 'overdue', label: 'Просрочено на 5 ч' });
    expect(dueView(hours(-50), false, now)).toMatchObject({ tone: 'overdue', label: 'Просрочено на 2 д' });
  });

  it('осталось меньше суток', () => {
    expect(dueView(hours(3), false, now)).toMatchObject({ tone: 'soon', label: 'Осталось 3 ч' });
    expect(dueView(hours(23.5), false, now)).toMatchObject({ tone: 'soon', label: 'Осталось 23 ч' });
  });

  it('дальний срок показывается датой', () => {
    const due = new Date(2026, 11, 7, 12, 0);
    const view = dueView(due.toISOString(), false, now);
    expect(view).toMatchObject({ tone: 'normal', label: 'до 07.12, 12:00' });
    expect(view?.title).toContain('Срок ответа');
  });

  it('наивная дата сервера читается как UTC', () => {
    expect(dueView('2026-12-04T06:00:00', false, now)).toMatchObject({ tone: 'overdue', label: 'Просрочено на 3 ч' });
  });

  it('после ответа и без срока ничего не показывается', () => {
    expect(dueView(hours(-5), true, now)).toBeNull();
    expect(dueView(null, false, now)).toBeNull();
    expect(dueView(undefined, false, now)).toBeNull();
  });
});

describe('срочность', () => {
  const base = { supply_status: null, unread_count: 0, answer_unread: false, due_at: null, activity_at: '2026-12-01T00:00:00' };

  it('ранги по порядку спецификации', () => {
    expect(urgencyRank({ ...base, id: 1, supply_status: 'claimed', due_at: hours(-1) }, now)).toBe(0);
    expect(urgencyRank({ ...base, id: 2, supply_status: 'answered', answer_unread: true, due_at: hours(-1) }, now)).toBe(1);
    expect(urgencyRank({ ...base, id: 3, supply_status: 'claimed', unread_count: 2 }, now)).toBe(2);
    expect(urgencyRank({ ...base, id: 4, supply_status: 'pending', due_at: hours(5) }, now)).toBe(3);
    expect(urgencyRank({ ...base, id: 5 }, now)).toBe(4);
  });

  it('сортировка: просрочено, ответ, непрочитанные, срок, затем свежая активность', () => {
    const items = [
      { ...base, id: 1, activity_at: '2026-12-01T00:00:00' },
      { ...base, id: 2, activity_at: '2026-12-03T00:00:00' },
      { ...base, id: 3, supply_status: 'pending' as const, due_at: hours(5) },
      { ...base, id: 4, supply_status: 'claimed' as const, unread_count: 1 },
      { ...base, id: 5, supply_status: 'answered' as const, answer_unread: true },
      { ...base, id: 6, supply_status: 'claimed' as const, due_at: hours(-2) },
      { ...base, id: 7, supply_status: 'claimed' as const, due_at: hours(-30) },
    ];
    expect(sortByUrgency(items, now).map((item) => item.id)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(items.map((item) => item.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('очередь снабжения: просроченные, по сроку, без срока в конце, отвеченные последними', () => {
    const queue = [
      { id: 1, supply_status: 'pending' as const, due_at: null, sent_at: '2026-12-03T00:00:00' },
      { id: 2, supply_status: 'pending' as const, due_at: hours(10), sent_at: '2026-12-01T00:00:00' },
      { id: 3, supply_status: 'claimed' as const, due_at: hours(-3), sent_at: '2026-12-01T00:00:00' },
      { id: 4, supply_status: 'answered' as const, due_at: hours(-50), sent_at: '2026-12-01T00:00:00', answered_at: '2026-12-02T00:00:00' },
      { id: 5, supply_status: 'pending' as const, due_at: null, sent_at: '2026-12-04T00:00:00' },
      { id: 6, supply_status: 'answered' as const, due_at: null, sent_at: '2026-12-01T00:00:00', answered_at: '2026-12-03T00:00:00' },
    ];
    expect(sortSupplyQueue(queue, now).map((item) => item.id)).toEqual([3, 2, 5, 1, 6, 4]);
  });
});
