import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrmHome } from '@/components/crm/home/crm-home';
import { buildPlan, formatMoneyShort } from '@/components/crm/home/home-model';
import { fetchActionQueue, fetchCrmHomeSummary, fetchOfferFunnel, requestJsonWithInit } from '@/lib/api';
import type { ActionItem, ActionQueue, CrmHomeSummary } from '@/lib/types';

const companyId = '00000000000000000000000000000002';
const auth = vi.hoisted(() => ({ role: 'manager' as string }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/crm',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    companyId, company: { id: companyId, name: 'SIRNICE', role: auth.role }, user: { id: 5 }, isObserver: auth.role === 'observer',
  }),
}));
vi.mock('@/components/crm/mail-unread-badge', () => ({ MailUnreadBadge: () => <span>3</span> }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  fetchActionQueue: vi.fn(), fetchCrmHomeSummary: vi.fn(), fetchOfferFunnel: vi.fn(), requestJsonWithInit: vi.fn(),
}));

const NOW = new Date('2026-12-11T09:00:00Z');
const hours = (value: number) => new Date(NOW.getTime() + value * 3_600_000).toISOString();

const item = (key: string, over: Partial<ActionItem> = {}): ActionItem => ({
  key, bucket: 'contact_due',
  request: { id: 1, number: 'SRN-1' },
  offer: { id: Number(key.replace(/\D/g, '')) || 1, number: `КП-${key}`, total_amount: 1_000_000, stage: 'sent', first_sent_at: '2026-12-01T10:00:00Z' },
  client: { id: 7, name: `Клиент ${key}`, source: 'local' },
  responsible: { user_id: 5, name: 'Менеджер' },
  due_at: null, overdue: false, urgent: false, since: '2026-12-01T10:00:00', callback: null,
  primary_action: 'schedule_callback', can_write: false, ...over,
});
const queueOf = (items: ActionItem[], over: Partial<ActionQueue> = {}): ActionQueue => ({
  items,
  counts: { answer_no_offer: 0, offer_not_sent: 0, contact_due: items.length, accepted_no_invoice: 2, contact_due_urgent: 0 },
  stuck_count: 0, responsibles: [], can_filter_responsible: false, generated_at: '2026-12-11T09:00:00', ...over,
});
const summaryOf = (over: Partial<CrmHomeSummary> = {}): CrmHomeSummary => ({
  scope: 'mine', generated_at: '2026-12-11T09:00:00',
  today: { calls: 4, reminders_done: 2, offers_sent: 1, done: 3, reminders_due: 2, reminders_overdue: 2 },
  week: {
    calls: 21,
    calls_by_day: ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']
      .map((date, index) => ({ date, count: index })),
  },
  clients: { total: 80, stale_30d: 12, never_contacted: 4 }, ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  auth.role = 'manager';
  vi.mocked(requestJsonWithInit).mockResolvedValue({ can_create: true, requests: [] });
  vi.mocked(fetchCrmHomeSummary).mockResolvedValue(summaryOf());
  vi.mocked(fetchOfferFunnel).mockResolvedValue({
    company_name: 'SIRNICE', start: '2026-12-01', end: '2026-12-11', coverage: {} as never,
    metrics: [{
      id: 'sent_chains', label: 'Отправлено КП', value: 6, unit: 'count', count: 6, denominator: null, sum: null,
      state: 'ok', period_basis: '', source: '',
    }],
  });
  vi.mocked(fetchActionQueue).mockResolvedValue(queueOf([
    item('offer:1', { overdue: true, urgent: true }),
    item('offer:2', { urgent: true }),
    item('offer:3'),
    item('offer:3b', { offer: { id: 3, number: 'КП-3', total_amount: 1_000_000, stage: 'sent', first_sent_at: null } }),
  ], { by_responsible: [
    { user_id: 5, name: 'Иван Петров', overdue_callbacks: 2, sent_without_contact: 1, answers_without_offer: 0, offers_in_work: 6 },
  ] }));
});

afterEach(() => {
  vi.useRealTimers();
  for (const mock of [fetchActionQueue, fetchCrmHomeSummary, fetchOfferFunnel, requestJsonWithInit]) vi.mocked(mock).mockReset();
});

// Пока плитка грузится, её имя «<название>: загрузка»: ждём настоящих чисел.
const tile = (name: string) => waitFor(() => {
  const link = screen.getByRole('link', { name: new RegExp(`^${name}:`) });
  expect(link.getAttribute('aria-label')).not.toContain('загрузка');
  return link;
});

describe('главная CRM', () => {
  it('считает плитки: просрочено, на сегодня, КП в работе', async () => {
    vi.mocked(requestJsonWithInit).mockResolvedValue({
      can_create: true,
      requests: [
        { id: 4, title: 'Фильтры', supply_status: 'answered', answer_unread: true, unread_count: 1 },
        { id: 3, title: 'Цилиндр', supply_status: 'claimed', unread_count: 2, first_unread_message_id: 31 },
        { id: 9, title: 'Коронки', supply_status: 'pending', due_at: hours(-5), unread_count: 0 },
      ],
    });
    render(<CrmHome companyId={companyId} />);
    // 1 КП с просрочкой + 2 просроченных напоминания + 1 просроченная заявка.
    const overdue = await tile('Просрочено');
    expect(overdue).toHaveAccessibleName('Просрочено: 4. 2 перезвона · 1 КП · 1 заявка');
    // сделано 3 + срочных не просроченных 1 + напоминаний на сегодня 2 = 6.
    const today = await tile('На сегодня');
    expect(today).toHaveAccessibleName(/На сегодня: 6\. сделано 3 из 6 · 4 звонка · 2 перезвона · 1 КП отправлено/);
    expect(today.querySelector('[class*=progressFill]')).toHaveStyle({ width: '50%' });
    expect(await tile('Заявки')).toHaveAccessibleName('Заявки: 2. 1 ответ · 1 сообщение');
    // Три разных КП по 1 000 000 (дубль offer id 3 не считается), согласовано = counts.accepted_no_invoice.
    expect((await tile('КП в работе')).getAttribute('aria-label')?.replace(/ /g, ' ')).toBe('КП в работе: 3 млн ₽. 3 КП · 2 согласовано');
  });

  it('форматирует деньги: млн и тысячи', () => {
    expect(formatMoneyShort(1_840_000).replace(/ /g, ' ')).toBe('1,8 млн ₽');
    expect(formatMoneyShort(245_000).replace(/ /g, ' ')).toBe('245 000 ₽');
  });

  it('у менеджера показывает «Мои клиенты» и недельный график, у администратора — воронку и команду', async () => {
    const { unmount } = render(<CrmHome companyId={companyId} />);
    const clients = await screen.findByRole('region', { name: 'Мои клиенты' });
    expect(within(clients).getByRole('link', { name: /Давно без звонка.*12/ })).toHaveAttribute('href', expect.stringContaining('view=clients'));
    expect(within(clients).getByText('3')).toBeInTheDocument();
    expect(screen.getByRole('figure', { name: /Мои звонки по дням: сб 0, вс 1.*чт 5, пт 6/ })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Воронка КП/ })).toBeNull();
    expect(vi.mocked(requestJsonWithInit).mock.calls[0][0]).toContain('mine=true');
    unmount();

    auth.role = 'admin';
    vi.mocked(fetchCrmHomeSummary).mockResolvedValue(summaryOf({ scope: 'company' }));
    render(<CrmHome companyId={companyId} />);
    const funnel = await screen.findByRole('region', { name: 'Воронка КП · декабрь' });
    expect(await within(funnel).findByText('Отправлено КП')).toBeInTheDocument();
    const team = screen.getByRole('region', { name: 'Команда · просрочки' });
    expect(within(team).getByRole('link', { name: /Иван Петров: просрочек 3, КП в работе 6/ })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Мои клиенты' })).toBeNull();
    expect(vi.mocked(requestJsonWithInit).mock.calls.at(-1)![0]).not.toContain('mine');
  });

  it('при ошибке сводки показывает «—», а очередь и заявки остаются', async () => {
    vi.mocked(fetchCrmHomeSummary).mockRejectedValue(new Error('Нет доступа'));
    render(<CrmHome companyId={companyId} />);
    expect(await tile('Просрочено')).toHaveAccessibleName(/^Просрочено: —/);
    expect(await tile('На сегодня')).toHaveAccessibleName(/^На сегодня: —/);
    expect(await tile('КП в работе')).toHaveAccessibleName(/^КП в работе: 3\sмлн/);
    expect(screen.getAllByRole('article').length).toBeGreaterThan(0);
  });

  it('сначала просроченное, затем срок сегодня, затем остальное, и ссылка на полную очередь', async () => {
    vi.mocked(fetchActionQueue).mockResolvedValue(queueOf([
      item('offer:10'), item('offer:11', { urgent: true }), item('offer:12', { overdue: true, urgent: true }),
      item('offer:13'), item('offer:14'), item('offer:15'), item('offer:16'),
    ]));
    vi.mocked(requestJsonWithInit).mockResolvedValue({
      can_create: true,
      requests: [{ id: 1, title: 'Гидромолот', supply_status: 'pending', due_at: hours(-5), unread_count: 0 }],
    });
    render(<CrmHome companyId={companyId} />);
    const list = await screen.findByRole('list', { name: 'Дела по срочности' });
    await within(list).findAllByRole('article');
    const entries = within(list).getAllByRole('listitem');
    expect(entries).toHaveLength(6);
    // Просроченное: КП и заявка, затем срочное сегодня, затем остальное.
    expect(entries[0]).toHaveTextContent('offer:12');
    expect(entries[1]).toHaveTextContent('Просрочено на 5 ч');
    expect(entries[2]).toHaveTextContent('offer:11');
    expect(entries[3]).toHaveTextContent('offer:10');
    const more = await screen.findByRole('link', { name: /Показать все 10/ });
    expect(new URL(more.getAttribute('href')!, 'http://x').searchParams.get('queue')).toBe('all');
  });

  it('buildPlan не теряет записи и держит порядок внутри уровня', () => {
    const rows = buildPlan([item('offer:1'), item('offer:2', { urgent: true })], []);
    expect(rows.map((row) => row.segment)).toEqual(['today', 'other']);
  });
});
