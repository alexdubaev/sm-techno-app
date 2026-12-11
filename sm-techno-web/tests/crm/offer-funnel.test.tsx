import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { OfferFunnel } from '@/components/admin-dashboard/offer-funnel';
import type { FunnelItem, FunnelMetric, OfferFunnel as OfferFunnelData } from '@/lib/types';
import { server } from '../auth/server';

const auth = vi.hoisted(() => ({ canViewAdminData: true }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ canViewAdminData: auth.canViewAdminData, isAdmin: auth.canViewAdminData, isObserver: false, companyId: 'company-b' }),
}));

const metric = (over: Partial<FunnelMetric> & Pick<FunnelMetric, 'id' | 'label'>): FunnelMetric => ({
  value: null, unit: 'count', count: 0, denominator: null, sum: null, state: 'ok',
  period_basis: `Основа ${over.id}`, source: `Источник ${over.id}`, ...over,
});

const metrics: FunnelMetric[] = [
  metric({ id: 'supply_response', label: 'Заявка → ответ снабжения', unit: 'hours', value: 3.5, median_hours: 3.5, avg_hours: 4.2, count: 4, denominator: 5 }),
  metric({ id: 'answer_to_send', label: 'Ответ снабжения → первая отправка КП', unit: 'hours', value: 26, median_hours: 26, avg_hours: 30, count: 2, denominator: 4 }),
  metric({ id: 'sent_chains', label: 'Отправленные КП', value: 3, count: 3, sum: 45000 }),
  metric({ id: 'accepted', label: 'Согласовано', value: 1, count: 1, denominator: 3, sum: 800 }),
  metric({ id: 'paid_conversion', label: 'Конверсия в сверенную оплату', unit: 'percent', value: null, count: 0, denominator: 3, state: 'unverified' }),
  metric({ id: 'no_next_step', label: 'Открытые КП без следующего шага', value: 2, count: 2, sum: 20000 }),
  metric({
    id: 'loss_reasons', label: 'Причины потери', value: 3, count: 3, sum: 30000,
    breakdown: [{ key: 'price', label: 'Цена', count: 2, sum: 20000 }, { key: 'deadline', label: 'Срок', count: 1, sum: 10000 }],
  }),
  metric({ id: 'no_contact_share', label: 'Отправлено без запланированного контакта', unit: 'percent', value: 33.3, count: 1, denominator: 3 }),
];

const funnel = (over: Partial<OfferFunnelData> = {}): OfferFunnelData => ({
  company_name: 'СМ ТЕХНО', start: '2026-11-30', end: '2026-12-06', metrics,
  coverage: { requests_since: '2026-12-03T09:00:00', request_offer_links_since: '2026-12-05T09:00:00', sent_offers: 6, legacy_first_sent: 2, note: 'Время считается только по данным, которые есть.' },
  ...over,
});

const item = (n: number, over: Partial<FunnelItem> = {}): FunnelItem => ({
  kind: 'chain', request_id: 100 + n, request_number: `CMT-${100 + n}`, offer_id: n, offer_number: `КП-${n}`,
  client_name: `Клиент ${n}`, responsible_name: 'Менеджер', at: '2026-12-02T09:00:00', value_hours: null, amount: 15000, reason: null, ...over,
});

const calls: URLSearchParams[] = [];

beforeEach(() => {
  auth.canViewAdminData = true;
  calls.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-06T09:00:00Z'));
  server.use(
    http.get('/api/crm/action-queue', () => HttpResponse.json({
      items: [], counts: {}, stuck_count: 0, responsibles: [{ user_id: 2, name: 'Менеджер' }], can_filter_responsible: true, generated_at: '',
    })),
    http.get('/api/crm/offer-funnel', ({ request }) => {
      const query = new URL(request.url).searchParams;
      calls.push(query);
      if (query.get('items')) {
        const metricId = query.get('metric');
        const rows = metricId === 'sent_chains' ? [item(1), item(2), item(3)]
          : metricId === 'loss_reasons' ? (query.get('reason') === 'price' ? [item(4, { reason: 'price' }), item(5, { reason: 'price' })] : [item(4), item(5), item(6)])
            : [item(7, { kind: 'request', offer_id: null, offer_number: null, amount: null, value_hours: 26 })];
        return HttpResponse.json({ ...funnel(), items: rows });
      }
      if (query.get('start') === '2026-11-23') {
        return HttpResponse.json(funnel({
          start: '2026-11-23', end: '2026-11-29',
          metrics: metrics.map((entry) => entry.id === 'no_contact_share' ? { ...entry, value: 66.7, count: 2, denominator: 3 }
            : entry.id === 'answer_to_send' ? { ...entry, value: 40, count: 1, denominator: 2 } : entry),
        }));
      }
      return HttpResponse.json(funnel());
    }),
  );
});

afterEach(() => { vi.useRealTimers(); });

const setup = () => userEvent.setup({ advanceTimers: () => undefined });

it('asks for the last 7 days by Moscow dates by default and labels each metric with period, denominator and source', async () => {
  render(<OfferFunnel />);
  expect(await screen.findByRole('heading', { name: 'Воронка КП' })).toBeInTheDocument();
  await screen.findByText('Заявка → ответ снабжения');
  const main = calls.find((query) => !query.get('items'))!;
  expect(main.get('start')).toBe('2026-11-30');
  expect(main.get('end')).toBe('2026-12-06');
  const card = screen.getByText('Заявка → ответ снабжения').closest('li') as HTMLElement;
  expect(within(card).getByText('3,5 ч')).toBeInTheDocument();
  expect(within(card).getByText(/медиана 3,5 ч · среднее 4,2 ч/)).toBeInTheDocument();
  expect(within(card).getByText(/Период 30\.11\.2026 — 06\.12\.2026 \(МСК\) · знаменатель: 5 · источник: Источник supply_response/)).toBeInTheDocument();
  expect(within(card).getByText('Основа supply_response')).toBeInTheDocument();
});

it('shows the manager × overdue block from by_responsible, and nothing without the field', async () => {
  server.use(http.get('/api/crm/action-queue', () => HttpResponse.json({
    items: [], counts: {}, stuck_count: 0, responsibles: [], can_filter_responsible: true, generated_at: '',
    by_responsible: [{ user_id: 2, name: 'Анна Петрова', overdue_callbacks: 3, sent_without_contact: 1, answers_without_offer: 0, offers_in_work: 5 }],
  })));
  const first = render(<OfferFunnel />);
  const block = await screen.findByRole('region', { name: 'Просрочки по менеджерам' });
  const row = within(block).getByText('Анна Петрова').closest('li') as HTMLElement;
  expect(within(row).getByText('Просроченные перезвоны').nextElementSibling).toHaveTextContent('3');
  expect(within(row).getByText('КП в работе').nextElementSibling).toHaveTextContent('5');
  first.unmount();
  server.use(http.get('/api/crm/action-queue', () => HttpResponse.json({
    items: [], counts: {}, stuck_count: 0, responsibles: [], can_filter_responsible: false, generated_at: '',
  })));
  render(<OfferFunnel />);
  await screen.findByText('Заявка → ответ снабжения');
  expect(screen.queryByRole('region', { name: 'Просрочки по менеджерам' })).toBeNull();
});

it('shows the «Согласовано» metric with its denominator and opens its list', async () => {
  render(<OfferFunnel />);
  const card = (await screen.findByText('Согласовано')).closest('li') as HTMLElement;
  expect(within(card).getByText(/знаменатель: 3/)).toBeInTheDocument();
  await userEvent.setup().click(within(card).getByRole('button', { name: /1/ }));
  await waitFor(() => expect(calls.some((query) => query.get('metric') === 'accepted' && query.get('items'))).toBe(true));
});

it('shows «Не сверено» instead of a conversion number and a «Нет данных» state', async () => {
  server.use(http.get('/api/crm/offer-funnel', () => HttpResponse.json(funnel({
    metrics: metrics.map((entry) => entry.id === 'answer_to_send' ? { ...entry, value: null, count: 0, state: 'no_data' as const } : entry),
  }))));
  render(<OfferFunnel />);
  const paid = (await screen.findByText('Конверсия в сверенную оплату')).closest('li') as HTMLElement;
  expect(within(paid).getByText('Не сверено')).toBeInTheDocument();
  expect(within(paid).queryByText(/%/)).not.toBeInTheDocument();
  expect(within(paid).getByText(/Источник оплат не подключён/)).toBeInTheDocument();
  expect(within(paid).queryByRole('button')).not.toBeInTheDocument();
  const answer = screen.getByText('Ответ снабжения → первая отправка КП').closest('li') as HTMLElement;
  expect(within(answer).getByText('Нет данных')).toBeInTheDocument();
});

it('shows the coverage block with the legacy count and the note', async () => {
  render(<OfferFunnel />);
  const coverage = (await screen.findByRole('heading', { name: 'Покрытие' })).closest('section') as HTMLElement;
  expect(within(coverage).getByText(/Заявки есть с 03\.12\.2026 12:00/)).toBeInTheDocument();
  expect(within(coverage).getByText(/Связи заявка ↔ КП есть с 05\.12\.2026 12:00/)).toBeInTheDocument();
  expect(within(coverage).getByText(/Отправленных КП: 6, из них .* восстановлена из прежней отметки: 2/)).toBeInTheDocument();
  expect(within(coverage).getByText('Время считается только по данным, которые есть.')).toBeInTheDocument();
});

it('opens a list with exactly as many rows as the number, for a count and for a loss reason', async () => {
  const user = setup();
  render(<OfferFunnel />);
  await user.click(await screen.findByRole('button', { name: /Отправленные КП: 3, открыть список/ }));
  let list = (await screen.findByRole('region', { name: 'Список: Отправленные КП' }));
  await waitFor(() => expect(within(list).getAllByRole('row')).toHaveLength(1 + 3));
  expect(within(list).getByRole('link', { name: /КП КП-1/ })).toHaveAttribute('href', '/commercial-offers/1?companyId=company-b');
  const request = calls.find((query) => query.get('items'))!;
  expect(request.get('metric')).toBe('sent_chains');
  expect(request.get('items')).toBe('1');

  await user.click(screen.getByRole('button', { name: /Цена\s*2 · / }));
  list = await screen.findByRole('region', { name: 'Список: Причины потери: Цена' });
  await waitFor(() => expect(within(list).getAllByRole('row')).toHaveLength(1 + 2));
  expect(calls.at(-1)!.get('reason')).toBe('price');
});

it('opens the list of a time metric from its case count', async () => {
  const user = setup();
  render(<OfferFunnel />);
  await user.click(await screen.findByRole('button', { name: /Ответ снабжения → первая отправка КП: записей 2, открыть список/ }));
  const list = await screen.findByRole('region', { name: 'Список: Ответ снабжения → первая отправка КП' });
  expect(await within(list).findByText('26 ч')).toBeInTheDocument();
  expect(within(list).getByRole('link', { name: 'Заявка CMT-107' })).toHaveAttribute('href', '/requests?request=107&companyId=company-b');
});

it('compares two periods side by side for answer-to-send and the share without a planned contact', async () => {
  const user = setup();
  render(<OfferFunnel />);
  await screen.findByText('Заявка → ответ снабжения');
  await user.click(screen.getByRole('button', { name: 'Сравнить периоды' }));
  const compare = await screen.findByRole('region', { name: 'Сравнение периодов' });
  const share = await within(compare).findByText('Отправлено без запланированного контакта');
  const row = share.closest('tr') as HTMLElement;
  expect(within(row).getByText('33,3 % · 1 из 3')).toBeInTheDocument();
  expect(within(row).getByText('66,7 % · 2 из 3')).toBeInTheDocument();
  const answer = within(compare).getByText('Ответ снабжения → первая отправка КП').closest('tr') as HTMLElement;
  expect(within(answer).getByText('26 ч · 2 из 4')).toBeInTheDocument();
  expect(within(answer).getByText('40 ч · 1 из 2')).toBeInTheDocument();
  expect(calls.some((query) => query.get('start') === '2026-11-23' && query.get('end') === '2026-11-29')).toBe(true);
});

it('shows nothing and sends no request for a user who cannot view admin data', async () => {
  auth.canViewAdminData = false;
  const { container } = render(<OfferFunnel />);
  expect(container).toBeEmptyDOMElement();
  expect(calls).toHaveLength(0);
});

it('shows the server error when the period is rejected', async () => {
  server.use(http.get('/api/crm/offer-funnel', () => HttpResponse.json({ detail: 'Период не больше 92 дней.' }, { status: 422 })));
  render(<OfferFunnel />);
  expect(await screen.findByText('Период не больше 92 дней.')).toBeInTheDocument();
});
