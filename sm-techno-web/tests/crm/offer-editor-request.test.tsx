import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import NewCommercialOfferPage from '@/app/commercial-offers/new/page';
import { LEGACY_COMPANY_ID } from '@/lib/company-context';
import { server } from '../auth/server';

const nav = vi.hoisted(() => ({ push: vi.fn(), search: '' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: nav.push }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
const auth = vi.hoisted(() => ({ companyId: '' }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: auth.companyId, isAdmin: false, isObserver: false, user: { id: 2 } }),
}));
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/crm/document-extraction-panel', () => ({ DocumentExtractionPanel: () => null }));

const line = (id: number, position: number, over: Record<string, unknown> = {}) => ({
  id, position, source: 'price', item_id: 100 + id, article: `A-${id}`, name: `Товар ${id}`, brand: 'Бренд',
  unit_name: 'шт', qty: id + 1, warehouse_id: null, warehouse_name: '', stock_qty_snapshot: null,
  sale_price_vat: null, price_source: 'none', needs_supply: false, note: '',
  supply_purchase_price_vat: null, supply_delivery_time: '', supply_note: '', ...over,
});
const requestRecord = {
  id: 10, request_number: 'CMT-0010', title: 'Заявка на товар', client_id: 7, client_name: 'ООО Ромашка',
  can_write: true, archived_at: null,
};
const answerText = 'Поставка 5 дней,\nцена за партию по договорённости';

type Body = { requestId?: number; operationKey?: string; clientId?: number; lines: { priceVat: number; name: string }[] };
const saved: Body[] = [];

function useRequestApi(lines: unknown[], request: Record<string, unknown> = requestRecord) {
  server.use(
    http.get('/api/requests/10', () => HttpResponse.json({ request, events: [] })),
    http.get('/api/requests/10/lines', () => HttpResponse.json({ lines, can_edit: true })),
    http.get('/api/requests/10/messages', () => HttpResponse.json({
      messages: [
        { id: 1, kind: 'handoff', body: 'Передано', created_at: '2026-12-05T08:00:00' },
        { id: 2, kind: 'answer', body: answerText, created_at: '2026-12-05T09:00:00' },
      ],
    })),
    http.get('/api/clients', () => HttpResponse.json({ items: [] })),
    http.get('/api/stock/catalog', () => HttpResponse.json({ items: [], total: 0, page: 1, pageSize: 30, categories: [], groups: [], summary: { catalog_count: 0 } })),
  );
}

beforeEach(() => {
  saved.length = 0;
  nav.push.mockClear();
  nav.search = 'request=10';
  auth.companyId = 'company-b';
});

it('fills client and lines from the request without copying the purchase price into the client price', async () => {
  useRequestApi([
    line(1, 2, { sale_price_vat: 150, price_source: 'catalog' }),
    line(2, 1, { supply_purchase_price_vat: 80, supply_delivery_time: '5 дней', needs_supply: true }),
  ]);
  render(<NewCommercialOfferPage />);

  expect(await screen.findByText('ООО Ромашка')).toBeInTheDocument();
  expect(screen.queryByPlaceholderText('Поиск по названию, ИНН или КПП')).not.toBeInTheDocument();
  const rows = within(await screen.findByRole('list', { name: 'Позиции КП' })).getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).getByText(/Товар 2/)).toBeInTheDocument();
  expect(within(rows[1]).getByText(/Товар 1/)).toBeInTheDocument();
  expect(within(rows[0]).getByLabelText('Цена с НДС, строка 1')).toHaveValue(null);
  expect(within(rows[0]).queryByText(/Закупка \(снабжение\)/)).not.toBeInTheDocument();
  expect(within(rows[1]).getByLabelText('Цена с НДС, строка 2')).toHaveValue(150);
  const answer = screen.getByRole('region', { name: 'Ответ снабжения' });
  expect(answer.textContent).toContain(answerText);
  expect(answer.textContent).not.toContain('Передано');
});

it('keeps save disabled until every price and the confirmation are set, then saves once with a stable key', async () => {
  useRequestApi([line(1, 1), line(2, 2, { sale_price_vat: 150, price_source: 'catalog' })]);
  let release: () => void = () => {};
  server.use(http.post('/api/commercial-offers/from-draft', async ({ request }) => {
    saved.push(await request.json() as Body);
    await new Promise<void>((resolve) => { release = resolve; });
    return HttpResponse.json({ offer: { id: 77 }, lines: [] });
  }));
  const user = userEvent.setup();
  render(<NewCommercialOfferPage />);
  const save = await screen.findByRole('button', { name: 'Сохранить КП' });
  await screen.findByRole('list', { name: 'Позиции КП' });
  const confirm = screen.getByRole('checkbox', { name: 'Клиентские цены проверены' });
  expect(save).toBeDisabled();
  await user.click(confirm);
  expect(save).toBeDisabled();
  await user.type(screen.getByLabelText('Цена с НДС, строка 1'), '99.5');
  await user.click(screen.getByLabelText('Клиентские цены проверены'));
  expect(save).toBeEnabled();
  await user.dblClick(save);
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(save).toBeDisabled();
  release();
  await waitFor(() => expect(nav.push).toHaveBeenCalledTimes(1));
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ requestId: 10, clientId: 7 });
  expect(saved[0].operationKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
  expect(saved[0].lines.map((item) => item.priceVat)).toEqual([99.5, 150]);
  expect(nav.push.mock.calls[0][0]).toContain('/commercial-offers/77');
});

it('keeps the form and reuses the operation key after a network error', async () => {
  useRequestApi([line(1, 1, { sale_price_vat: 10, price_source: 'catalog' })]);
  let attempts = 0;
  server.use(http.post('/api/commercial-offers/from-draft', async ({ request }) => {
    saved.push(await request.json() as Body);
    attempts += 1;
    return attempts === 1 ? HttpResponse.error() : HttpResponse.json({ offer: { id: 78 }, lines: [] });
  }));
  const user = userEvent.setup();
  render(<NewCommercialOfferPage />);
  await user.click(await screen.findByRole('checkbox', { name: 'Клиентские цены проверены' }));
  await user.click(screen.getByRole('button', { name: 'Сохранить КП' }));
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.getByLabelText('Цена с НДС, строка 1')).toHaveValue(10);
  expect(screen.getByRole('checkbox', { name: 'Клиентские цены проверены' })).toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Сохранить КП' }));
  await waitFor(() => expect(nav.push).toHaveBeenCalled());
  expect(saved).toHaveLength(2);
  expect(saved[1].operationKey).toBe(saved[0].operationKey);
});

it('finds the supply answer by last_answer_id when the chat after it is longer than one page', async () => {
  useRequestApi([line(1, 1)]);
  const requested: string[] = [];
  server.use(http.get('/api/requests/10/messages', ({ request }) => {
    const before = new URL(request.url).searchParams.get('before');
    requested.push(before ?? '');
    if (!before) {
      return HttpResponse.json({
        messages: Array.from({ length: 50 }, (_, index) => ({ id: 100 + index, kind: 'message', body: `Сообщение ${index}`, created_at: '2026-12-05T10:00:00' })),
        before: 100, last_answer_id: 2,
      });
    }
    return HttpResponse.json({
      messages: [
        { id: 1, kind: 'handoff', body: 'Передано', created_at: '2026-12-05T08:00:00' },
        { id: 2, kind: 'answer', body: answerText, created_at: '2026-12-05T09:00:00' },
      ],
      before: null, last_answer_id: 2,
    });
  }));
  render(<NewCommercialOfferPage />);
  const answer = await screen.findByRole('region', { name: 'Ответ снабжения' });
  expect(answer.textContent).toContain(answerText);
  expect(requested).toEqual(['', '100']);
});

it('after a 409 for a changed form it offers the saved offer and the next save uses a new key', async () => {
  useRequestApi([line(1, 1, { sale_price_vat: 10, price_source: 'catalog' })]);
  let attempts = 0;
  server.use(http.post('/api/commercial-offers/from-draft', async ({ request }) => {
    saved.push(await request.json() as Body);
    attempts += 1;
    return attempts === 1
      ? HttpResponse.json({ detail: 'Эта отправка уже сохранила другое КП.' }, { status: 409 })
      : HttpResponse.json({ offer: { id: 79 }, lines: [] });
  }));
  const user = userEvent.setup();
  render(<NewCommercialOfferPage />);
  await user.click(await screen.findByRole('checkbox', { name: 'Клиентские цены проверены' }));
  await user.click(screen.getByRole('button', { name: 'Сохранить КП' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('КП по этой форме уже сохранено');
  expect(within(alert).getByRole('link', { name: 'Открыть КП заявки' })).toHaveAttribute('href', expect.stringContaining('/requests?request=10'));
  await user.click(screen.getByRole('button', { name: 'Сохранить КП' }));
  await waitFor(() => expect(nav.push).toHaveBeenCalled());
  expect(saved).toHaveLength(2);
  expect(saved[1].operationKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
  expect(saved[1].operationKey).not.toBe(saved[0].operationKey);
});

it('shows a hint instead of lines and blocks saving when the request has no client', async () => {
  useRequestApi([], { ...requestRecord, client_id: null, client_name: null });
  render(<NewCommercialOfferPage />);
  expect(await screen.findByText(/Привяжите клиента к заявке/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Вернуться к заявке' })).toHaveAttribute('href', expect.stringContaining('/requests?request=10'));
  expect(screen.queryByRole('button', { name: 'Сохранить КП' })).not.toBeInTheDocument();
});

it('offers manual lines and warehouse rows from the catalog for СМ ТЕХНО without a request', async () => {
  nav.search = '';
  auth.companyId = LEGACY_COMPANY_ID;
  server.use(
    http.get('/api/clients', () => HttpResponse.json({ items: [] })),
    http.get('/api/stock/catalog', () => HttpResponse.json({
      items: ['1', '2'].map((warehouse) => ({
        id: 5, sku: 'K-5', name: 'Кабель', printName: '', categoryName: 'Кабели', groupName: '', createdAt: '', quantity: 9,
        price: 100, onecKey: '', unitKey: '', unitName: 'м', hasStock: true, isLinkedToOneC: false, warehouseCount: 2,
        topWarehouseName: '', warehouseSummary: '', catalogRowKey: `5:${warehouse}`, rowWarehouseId: Number(warehouse),
        rowWarehouseName: `Склад ${warehouse}`, rowQuantity: 4, rowRack: '', rowCell: '', rowLocationLabel: '',
        warehouses: [{ warehouseId: 1, warehouseName: 'Склад 1', quantity: 4, price: 110, rack: '', cell: '', locationLabel: '' },
          { warehouseId: 2, warehouseName: 'Склад 2', quantity: 5, price: 120, rack: '', cell: '', locationLabel: '' }],
      })),
      total: 2, page: 1, pageSize: 30, categories: [], groups: [], summary: { catalog_count: 1 },
    })),
    // Подсказку цены даёт сервер: склад 1 исключён из клиентского прайса и цены не даёт.
    http.post('/api/requests/line-prices', async ({ request }) => {
      const { lines } = await request.json() as { lines: { item_id: number; warehouse_id: number | null }[] };
      return HttpResponse.json({ lines: lines.map((line) => ({
        ...line, name: 'Кабель', sale_price_vat: line.warehouse_id === 2 ? 120 : null,
        price_source: line.warehouse_id === 2 ? 'warehouse' : 'none', needs_supply: line.warehouse_id !== 2,
      })) });
    }),
  );
  const user = userEvent.setup();
  render(<NewCommercialOfferPage />);
  expect(await screen.findByRole('radio', { name: 'Из Excel' })).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'Добавить K-5 (Склад 2) в КП' }));
  expect(screen.getByRole('button', { name: 'Добавить K-5 (Склад 2) в КП' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Добавить K-5 (Склад 1) в КП' })).toBeEnabled();
  await waitFor(() => expect(screen.getByLabelText('Цена с НДС, строка 1')).toHaveValue(120));
  await user.click(screen.getByRole('button', { name: 'Добавить K-5 (Склад 1) в КП' }));
  await screen.findByLabelText('Цена с НДС, строка 2');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getByLabelText('Цена с НДС, строка 2')).toHaveValue(null);
  await user.click(screen.getByRole('button', { name: 'Добавить строку вручную' }));
  await user.type(screen.getByLabelText('Наименование, строка 3'), 'Монтаж');
  expect(screen.getByLabelText('Наименование, строка 3')).toHaveValue('Монтаж');
});

it('from=crm keeps the mark on «Вернуться к заявке» and on the saved offer card', async () => {
  nav.search = 'request=10&from=crm';
  useRequestApi([line(1, 1, { sale_price_vat: 10, price_source: 'catalog' })]);
  server.use(http.post('/api/commercial-offers/from-draft', () => HttpResponse.json({ offer: { id: 79 }, lines: [] })));
  const user = userEvent.setup();
  render(<NewCommercialOfferPage />);
  await user.click(await screen.findByRole('checkbox', { name: 'Клиентские цены проверены' }));
  expect(screen.getByRole('link', { name: 'Вернуться к заявке' })).toHaveAttribute('href', '/requests?request=10&from=crm&companyId=company-b');
  await user.click(screen.getByRole('button', { name: 'Сохранить КП' }));
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/commercial-offers/79?saved=1&from=crm&companyId=company-b'));
});
