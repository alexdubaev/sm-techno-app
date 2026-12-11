import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import CommercialOfferDetailsPage from '@/app/commercial-offers/[id]/page';
import CommercialOffersPage from '@/app/commercial-offers/page';
import { invalidateApiCache } from '@/lib/api';
import { server } from '../auth/server';

const nav = vi.hoisted(() => ({ search: '' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '5' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
const auth = vi.hoisted(() => ({ isObserver: false, role: 'manager' }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    companyId: 'company-b', isAdmin: auth.role === 'admin', isObserver: auth.isObserver, user: { id: 2 }, company: { role: auth.role },
  }),
}));
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

function viewport(mobile: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: mobile, media: query, addEventListener() {}, removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
}

const offer = (id: number, over: Record<string, unknown> = {}) => ({
  id, number: `КП-${id}`, clientSource: 'local', counterpartyId: null, crmClientId: 7, clientName: `Клиент ${id}`,
  offerDate: '2026-12-05', status: 'Создано', sentAt: '', sentTo: '', sourceFilename: '', notes: '', lineCount: 1,
  totalAmount: 1500, createdByName: 'Менеджер', createdByUsername: 'm', createdAt: '2026-12-05T09:00:00',
  updatedAt: '2026-12-05T09:00:00', hasSourceFile: false, requestId: null, requestNumber: null,
  stage: 'draft', firstSentAt: null, closure: null, callback: null, acceptedAt: null, canWrite: true, ...over,
});

const journal = [
  offer(1, { requestId: 10, requestNumber: 'SRN-0010', clientName: 'ООО Ромашка' }),
  offer(2, { stage: 'sent', sentAt: '2026-12-05T10:00:00', clientName: 'ИП Василёк' }),
  offer(3, { stage: 'closed', closure: { reason: 'price', note: '', closedAt: '2026-12-05T11:00:00', closedByName: 'М' }, clientName: 'ООО Ландыш' }),
];

beforeEach(() => {
  nav.search = '';
  auth.isObserver = false;
  auth.role = 'manager';
  server.use(http.get('/api/commercial-offers', () => HttpResponse.json({ items: journal })));
});

it('shows cards on a phone with client, number, amount, status, next step and links, and no table', async () => {
  viewport(true);
  render(<CommercialOffersPage />);
  const first = (await screen.findByText('ООО Ромашка')).closest('li') as HTMLElement;
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(within(first).getByRole('link', { name: 'КП-1' })).toHaveAttribute('href', '/commercial-offers/1');
  expect(within(first).getByText('Черновик')).toBeInTheDocument();
  expect(within(first).getByText('Отметить отправку')).toBeInTheDocument();
  expect(within(first).getByText(/1\s500,00/)).toBeInTheDocument();
  expect(within(first).getByRole('link', { name: 'Заявка SRN-0010' })).toHaveAttribute('href', '/requests?request=10&companyId=company-b');
  expect(within(first).getByRole('button', { name: 'Excel' })).toBeInTheDocument();
  const second = screen.getByText('ИП Василёк').closest('li') as HTMLElement;
  expect(within(second).getByText('Отправлено')).toBeInTheDocument();
  expect(within(second).getByText('Назначить перезвон')).toBeInTheDocument();
  expect(within(screen.getByText('ООО Ландыш').closest('li') as HTMLElement).getByText('Закрыто: Цена')).toBeInTheDocument();
});

it.each([true, false])('filters by stage and searches by number, client and request (mobile=%s)', async (mobile) => {
  viewport(mobile);
  const user = userEvent.setup();
  render(<CommercialOffersPage />);
  await screen.findByText('ООО Ромашка');
  await user.click(screen.getByRole('button', { name: 'Отправлено' }));
  expect(screen.queryByText('ООО Ромашка')).not.toBeInTheDocument();
  expect(screen.getByText('ИП Василёк')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Все' }));
  await user.type(screen.getByRole('searchbox'), 'srn-0010');
  expect(screen.getByText('ООО Ромашка')).toBeInTheDocument();
  expect(screen.queryByText('ИП Василёк')).not.toBeInTheDocument();
  await user.clear(screen.getByRole('searchbox'));
  await user.type(screen.getByRole('searchbox'), 'ландыш');
  expect(screen.queryByText('ООО Ромашка')).not.toBeInTheDocument();
  expect(screen.getByText('ООО Ландыш')).toBeInTheDocument();
  await user.clear(screen.getByRole('searchbox'));
  await user.type(screen.getByRole('searchbox'), 'КП-2');
  expect(screen.getByText('ИП Василёк')).toBeInTheDocument();
  expect(screen.queryByText('ООО Ландыш')).not.toBeInTheDocument();
});

it('keeps the desktop table with status and next step columns', async () => {
  viewport(false);
  render(<CommercialOffersPage />);
  expect(await screen.findByRole('columnheader', { name: /Следующий шаг/ })).toBeInTheDocument();
  const row = screen.getAllByRole('row').find((item) => within(item).queryByText('ИП Василёк')) as HTMLElement;
  expect(within(row).getByText('Отправлено')).toBeInTheDocument();
  expect(within(row).getByText('Назначить перезвон')).toBeInTheDocument();
});

it('shows next-step actions on the offer card and hides them from an observer', async () => {
  viewport(false);
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({ offer: offer(5), lines: [] })));
  const { unmount } = render(<CommercialOfferDetailsPage />);
  const block = (await screen.findByRole('heading', { name: 'Следующий шаг' })).closest('section') as HTMLElement;
  expect(within(block).getByRole('button', { name: 'Отметить отправку' })).toBeInTheDocument();
  expect(within(block).getByRole('button', { name: 'Закрыть КП' })).toBeInTheDocument();
  unmount();

  auth.isObserver = true;
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({ offer: offer(5), lines: [] })));
  render(<CommercialOfferDetailsPage />);
  await screen.findByRole('heading', { name: 'Следующий шаг' });
  expect(screen.queryByRole('button', { name: 'Отметить отправку' })).not.toBeInTheDocument();
});

it('offers return to work on a closed offer', async () => {
  viewport(false);
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({
    offer: offer(5, { stage: 'closed', closure: { reason: 'deadline', note: 'не успели', closedAt: '2026-12-05T11:00:00', closedByName: 'М' } }),
    lines: [],
  })));
  render(<CommercialOfferDetailsPage />);
  const block = (await screen.findByRole('heading', { name: 'Следующий шаг' })).closest('section') as HTMLElement;
  expect(within(block).getByText(/Закрыто: Срок/)).toBeInTheDocument();
  expect(within(block).getByRole('button', { name: 'Вернуть в работу' })).toBeInTheDocument();
});

const activeCallback = (over: Record<string, unknown> = {}) => ({
  id: 9, offerId: 5, dueAt: '2026-12-20T07:00:00Z', assigneeId: 2, assigneeName: 'Исполнитель', status: 'active',
  result: '', updatedAt: '2026-12-05T10:00:00', history: [], ...over,
});

it('lets an agreed offer be closed from the offer card', async () => {
  viewport(false);
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({
    offer: offer(5, { stage: 'accepted', sentAt: '2026-12-05T10:00:00', acceptedAt: '2026-12-05T11:00:00' }), lines: [],
  })));
  render(<CommercialOfferDetailsPage />);
  const block = (await screen.findByRole('heading', { name: 'Следующий шаг' })).closest('section') as HTMLElement;
  expect(within(block).getByRole('button', { name: 'Закрыть КП' })).toBeInTheDocument();
});

it('lets the callback assignee who is not the author reschedule and complete it, but not close the offer', async () => {
  viewport(false);
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({
    offer: offer(5, { stage: 'sent', sentAt: '2026-12-05T10:00:00', canWrite: false, callback: activeCallback() }), lines: [],
  })));
  render(<CommercialOfferDetailsPage />);
  const block = (await screen.findByRole('heading', { name: 'Следующий шаг' })).closest('section') as HTMLElement;
  expect(within(block).getByRole('button', { name: 'Перезвон' })).toBeInTheDocument();
  expect(within(block).getByRole('button', { name: 'Перенести перезвон' })).toBeInTheDocument();
  expect(within(block).queryByRole('button', { name: 'Закрыть КП' })).not.toBeInTheDocument();
});

it('gives an admin the assignee list of people who can see the offer', async () => {
  viewport(false);
  auth.role = 'admin';
  const requested: string[] = [];
  server.use(
    http.get('/api/commercial-offers/5', () => HttpResponse.json({
      offer: offer(5, { stage: 'sent', sentAt: '2026-12-05T10:00:00', callback: activeCallback() }), lines: [],
    })),
    http.get('/api/commercial-offers/5/callback-assignees', ({ request }) => {
      requested.push(request.headers.get('X-Company-Id') ?? '');
      return HttpResponse.json({ assignees: [{ user_id: 2, name: 'Исполнитель' }, { user_id: 8, name: 'Заместитель' }] });
    }),
  );
  const user = userEvent.setup();
  render(<CommercialOfferDetailsPage />);
  await user.click(await screen.findByRole('button', { name: 'Перенести перезвон' }));
  const picker = await screen.findByRole('combobox', { name: 'Исполнитель' });
  expect(await within(picker).findByRole('option', { name: 'Заместитель' })).toBeInTheDocument();
  expect(within(picker).getByRole('option', { name: 'Не менять (Исполнитель)' })).toBeInTheDocument();
  expect(requested).toEqual(['company-b']);
});

it('scopes the journal and the offer card in the CRM styles so badges, panels and controls are styled', async () => {
  viewport(true);
  const { unmount } = render(<CommercialOffersPage />);
  const card = (await screen.findByText('ООО Ромашка')).closest('li') as HTMLElement;
  expect(card.closest('.crm-request-ui')).not.toBeNull();
  unmount();
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({ offer: offer(5), lines: [] })));
  render(<CommercialOfferDetailsPage />);
  const block = (await screen.findByRole('heading', { name: 'Следующий шаг' })).closest('section') as HTMLElement;
  expect(block.closest('.crm-request-ui')).not.toBeNull();
});

it('shows the last completed callback with date, assignee and result, and the moves of the active one', async () => {
  viewport(true);
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({
    offer: offer(5, {
      stage: 'sent', sentAt: '2026-12-03T10:00:00',
      callback: activeCallback({ history: [
        { oldDueAt: '2026-12-18T07:00:00Z', newDueAt: '2026-12-19T07:00:00Z', createdAt: '2026-12-06T08:30:00' },
        { oldDueAt: '2026-12-19T07:00:00Z', newDueAt: '2026-12-20T07:00:00Z', createdAt: '2026-12-06T09:00:00.123456' },
      ] }),
      lastCallback: activeCallback({
        id: 4, status: 'completed', result: 'Клиент думает, перезвонить после совещания', assigneeName: 'Иванов',
        completedAt: '2026-12-04T12:15:00', updatedAt: '2026-12-04T12:15:00', dueAt: '2026-12-04T09:00:00Z',
      }),
    }),
    lines: [],
  })));
  render(<CommercialOfferDetailsPage />);
  const moves = await screen.findByRole('region', { name: 'Переносы перезвона' });
  const items = within(moves).getAllByRole('listitem');
  expect(items.map((item) => item.textContent)).toEqual([
    'С 18.12 10:00 на 19.12 10:00 · перенесён 06.12 11:30',
    'С 19.12 10:00 на 20.12 10:00 · перенесён 06.12 12:00',
  ]);
  const last = screen.getByRole('region', { name: 'Прошлый перезвон' });
  expect(within(last).getByText('Выполнен 04.12.2026 15:15 · исполнитель Иванов')).toBeInTheDocument();
  expect(within(last).getByText('Результат: Клиент думает, перезвонить после совещания')).toBeInTheDocument();
});

it('shows no callback history when there is none', async () => {
  viewport(false);
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({
    offer: offer(5, { stage: 'sent', sentAt: '2026-12-03T10:00:00', callback: activeCallback(), lastCallback: null }), lines: [],
  })));
  render(<CommercialOfferDetailsPage />);
  await screen.findByRole('heading', { name: 'Следующий шаг' });
  expect(screen.queryByRole('region', { name: 'Переносы перезвона' })).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Прошлый перезвон' })).not.toBeInTheDocument();
});

it('shows the «not sent» banner after saving only while the offer is a draft', async () => {
  viewport(true);
  nav.search = 'saved=1';
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({ offer: offer(5), lines: [] })));
  const { unmount } = render(<CommercialOfferDetailsPage />);
  expect(await screen.findByText('КП сохранено в журнале. Клиенту не отправлено.')).toBeInTheDocument();
  unmount();

  for (const over of [
    { stage: 'sent', sentAt: '2026-12-05T10:00:00', firstSentAt: '2026-12-05T10:00:00' },
    { stage: 'accepted', sentAt: '2026-12-05T10:00:00', acceptedAt: '2026-12-05T11:00:00' },
  ]) {
    invalidateApiCache();
    server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({ offer: offer(5, over), lines: [] })));
    const view = render(<CommercialOfferDetailsPage />);
    // Бейдж стадии в шапке подтверждает, что пришло уже отправленное КП.
    const header = (await screen.findByRole('heading', { name: 'КП КП-5' })).closest('header') as HTMLElement;
    expect(within(header).getByText(over.stage === 'sent' ? 'Отправлено' : 'Согласовано')).toBeInTheDocument();
    expect(screen.queryByText(/Клиенту не отправлено/)).not.toBeInTheDocument();
    view.unmount();
  }
});

it('counts closed offers that were once sent in «Отправлено», counter and filter agree', async () => {
  viewport(false);
  const closedSent = offer(4, { stage: 'closed', firstSentAt: '2026-12-04T10:00:00', clientName: 'ООО Мак',
    closure: { reason: 'won', note: '', closedAt: '2026-12-05T11:00:00', closedByName: 'М' } });
  server.use(http.get('/api/commercial-offers', () => HttpResponse.json({ items: [...journal, closedSent] })));
  const user = userEvent.setup();
  render(<CommercialOffersPage />);
  await screen.findByText('ООО Мак');
  const chip = screen.getAllByText('Отправлено', { selector: 'span.text-\\[9px\\]' })[0].parentElement as HTMLElement;
  expect(chip).toHaveTextContent('Отправлено2');
  await user.click(screen.getByRole('button', { name: 'Отправлено' }));
  expect(screen.getByText('ООО Мак')).toBeInTheDocument();
  expect(screen.getByText('ИП Василёк')).toBeInTheDocument();
  expect(screen.queryByText('ООО Ландыш')).not.toBeInTheDocument();
});

it('desktop table: widths key v5 and a layout that fits 1280 with «Создано» and «Действия» visible; tap targets >= 40px', async () => {
  viewport(false);
  render(<CommercialOffersPage />);
  await screen.findByText('ООО Ромашка');
  const headers = screen.getAllByRole('columnheader').map((cell) => cell.textContent);
  expect(headers).toEqual(expect.arrayContaining(['Статус', 'Создано', 'Действия']));
  const { OFFERS_TABLE_COLUMNS } = await import('@/app/commercial-offers/columns');
  expect(OFFERS_TABLE_COLUMNS.reduce((sum, column) => sum + column.width, 0)).toBeLessThanOrEqual(966);
  expect(OFFERS_TABLE_COLUMNS.reduce((sum, column) => sum + (column.minWidth ?? 0), 0)).toBeLessThanOrEqual(966);
  expect(OFFERS_TABLE_COLUMNS.find((column) => column.key === 'status')!.minWidth).toBeGreaterThanOrEqual(150);
  expect(screen.getAllByRole('link', { name: 'Открыть' })[0].className).toMatch(/min-h-10/);
});
