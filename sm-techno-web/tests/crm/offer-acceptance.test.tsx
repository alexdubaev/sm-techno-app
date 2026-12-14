import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import CommercialOfferDetailsPage from '@/app/commercial-offers/[id]/page';
import { PaymentStatusView } from '@/components/offers/offer-chain';
import type { InvoiceCheck, OfferAcceptance, PaymentStatus } from '@/lib/types';
import { server } from '../auth/server';

const nav = vi.hoisted(() => ({ search: '' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '5' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
const auth = vi.hoisted(() => ({ isObserver: false, onec: true, companyId: 'company-b' }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    companyId: auth.companyId, isAdmin: false, isObserver: auth.isObserver, user: { id: 2 },
    company: { role: 'user', capabilities: { onec: auth.onec } },
  }),
}));
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

const offer = (over: Record<string, unknown> = {}) => ({
  id: 5, number: 'КП-5', clientSource: 'local', counterpartyId: null, crmClientId: 7, clientName: 'ООО Ромашка',
  offerDate: '2026-12-05', status: 'Отправлено', sentAt: '2026-12-05T10:00:00', sentTo: '', sourceFilename: '', notes: '',
  lineCount: 2, totalAmount: 15000, createdByName: 'Менеджер', createdByUsername: 'm', createdAt: '2026-12-05T09:00:00',
  updatedAt: '2026-12-05T10:00:00', hasSourceFile: false, requestId: 10, requestNumber: 'SRN-0010',
  stage: 'sent', firstSentAt: '2026-12-05T10:00:00', closure: null, callback: null, acceptedAt: null, canWrite: true, ...over,
});

const line = (id: number, qty: number, over: Record<string, unknown> = {}) => ({
  id, offerId: 5, rowNo: id, itemId: id, article: `A-${id}`, name: `Товар ${id}`, brand: '', qty, priceVat: 1500,
  amountVat: qty * 1500, deliveryTime: '', note: '', warehouseId: 1, warehouseName: 'Склад 1', ...over,
});

const lines = [line(1, 10), line(2, 4)];

const unverified: PaymentStatus = {
  state: 'unverified', source: '1С (чтения оплат в приложении нет)',
  reason: 'Источник оплат для компании не подключён — сверка не выполняется',
  expectedAmount: null, paidAmount: null, unmatchedReceipts: [],
};

const acceptance = (over: Partial<OfferAcceptance> = {}): OfferAcceptance => ({
  id: 41, acceptedAt: '2026-12-05T10:30:00', actorName: 'Менеджер', note: '', lineCount: 1, offerLineCount: 2,
  lines: [{ offerLineId: 1, rowNo: 1, article: 'A-1', name: 'Товар 1', qtyOffered: 10, qtyAccepted: 7, priceVat: 1500, warehouseId: 1, warehouseName: 'Склад 1' }],
  totalAccepted: 10500, ...over,
});

const check: InvoiceCheck = {
  generatedAt: '2026-12-06T08:00:00',
  lines: [
    {
      offerLineId: 1, name: 'Товар 1', qtyAccepted: 7, agreedPriceVat: 1500, warehouseId: 1, warehouseName: 'Склад 1',
      currentPriceVat: 1700, warehouseQty: 5, appReservedQty: 1, totalStockQty: 12, confirmed: 'needs_check',
      supplyDeliveryTime: '', source: 'Импорт остатков', sourceUpdatedAt: '2026-12-06T07:00:00',
      flags: ['price_changed', 'qty_short'],
    },
    {
      offerLineId: 2, name: 'Товар 2', qtyAccepted: 4, agreedPriceVat: 1500, warehouseId: 9, warehouseName: 'Склад закрыт',
      currentPriceVat: null, warehouseQty: null, appReservedQty: null, totalStockQty: 3, confirmed: 'supply_answer',
      supplyDeliveryTime: '3 дня', source: 'Импорт остатков', sourceUpdatedAt: null, flags: ['warehouse_missing'],
    },
  ],
};

function mockOffer(over: Record<string, unknown> = {}, list = lines) {
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({ offer: offer(over), lines: list })));
}
function mockState(state: { acceptance: OfferAcceptance | null; check: InvoiceCheck | null; payment: PaymentStatus }) {
  server.use(http.get('/api/commercial-offers/5/acceptance', () => HttpResponse.json(state)));
}

beforeEach(() => {
  nav.search = '';
  auth.isObserver = false;
  auth.onec = true;
  auth.companyId = 'company-b';
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, addEventListener() {}, removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});

it('records 7 of 10 with a stable operation key and sends one request on a double press', async () => {
  mockOffer();
  mockState({ acceptance: null, check: null, payment: unverified });
  const bodies: { operationKey: string; lines: { lineId: number; qty: number }[] }[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  server.use(http.post('/api/commercial-offers/5/acceptance', async ({ request }) => {
    bodies.push(await request.json() as (typeof bodies)[number]);
    await gate;
    return HttpResponse.json({ acceptance: acceptance(), check, payment: unverified });
  }));
  const user = userEvent.setup();
  render(<CommercialOfferDetailsPage />);
  await user.click(await screen.findByRole('button', { name: 'Клиент согласился' }));

  const sheet = await screen.findByRole('dialog');
  expect(within(sheet).getByRole('checkbox', { name: /Строка 1/ })).toBeChecked();
  expect(within(sheet).getByRole('checkbox', { name: /Строка 2/ })).toBeChecked();
  expect(within(sheet).getByLabelText('Количество, строка 1')).toHaveValue('10');

  await user.clear(within(sheet).getByLabelText('Количество, строка 1'));
  await user.type(within(sheet).getByLabelText('Количество, строка 1'), '7');
  await user.click(within(sheet).getByRole('checkbox', { name: /Строка 2/ }));

  const submit = within(sheet).getByRole('button', { name: 'Записать согласие' });
  await user.dblClick(submit);
  expect(bodies).toHaveLength(1);
  expect(bodies[0].lines).toEqual([{ lineId: 1, qty: 7 }]);
  expect(bodies[0].operationKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
  release();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(bodies).toHaveLength(1);
});

it('keeps the same operation key when a failed save is repeated', async () => {
  mockOffer();
  mockState({ acceptance: null, check: null, payment: unverified });
  const keys: string[] = [];
  server.use(http.post('/api/commercial-offers/5/acceptance', async ({ request }) => {
    keys.push(((await request.json()) as { operationKey: string }).operationKey);
    return keys.length === 1
      ? HttpResponse.json({ detail: 'Сеть пропала' }, { status: 500 })
      : HttpResponse.json({ acceptance: acceptance(), check, payment: unverified });
  }));
  const user = userEvent.setup();
  render(<CommercialOfferDetailsPage />);
  await user.click(await screen.findByRole('button', { name: 'Клиент согласился' }));
  const sheet = await screen.findByRole('dialog');
  await user.click(within(sheet).getByRole('button', { name: 'Записать согласие' }));
  expect(await within(sheet).findByRole('alert')).toBeInTheDocument();
  await user.click(within(sheet).getByRole('button', { name: 'Записать согласие' }));
  await waitFor(() => expect(keys).toHaveLength(2));
  expect(keys[1]).toBe(keys[0]);
});

it('blocks a quantity above the offer, zero, and an empty selection', async () => {
  mockOffer();
  mockState({ acceptance: null, check: null, payment: unverified });
  const post = vi.fn();
  server.use(http.post('/api/commercial-offers/5/acceptance', () => { post(); return HttpResponse.json({}); }));
  const user = userEvent.setup();
  render(<CommercialOfferDetailsPage />);
  await user.click(await screen.findByRole('button', { name: 'Клиент согласился' }));
  const sheet = await screen.findByRole('dialog');
  const submit = within(sheet).getByRole('button', { name: 'Записать согласие' });

  await user.clear(within(sheet).getByLabelText('Количество, строка 1'));
  await user.type(within(sheet).getByLabelText('Количество, строка 1'), '11');
  expect(within(sheet).getByText('Не больше 10, как в КП')).toBeInTheDocument();
  expect(submit).toBeDisabled();

  await user.clear(within(sheet).getByLabelText('Количество, строка 1'));
  await user.type(within(sheet).getByLabelText('Количество, строка 1'), '0');
  expect(within(sheet).getByText('Укажите количество больше нуля')).toBeInTheDocument();
  expect(submit).toBeDisabled();

  await user.click(within(sheet).getByRole('checkbox', { name: /Строка 1/ }));
  await user.click(within(sheet).getByRole('checkbox', { name: /Строка 2/ }));
  expect(submit).toBeDisabled();
  expect(post).not.toHaveBeenCalled();
});

it('disables «Клиент согласился» for a draft with a hint and hides it from an observer', async () => {
  mockOffer({ stage: 'draft', sentAt: '', firstSentAt: null });
  mockState({ acceptance: null, check: null, payment: unverified });
  const { unmount } = render(<CommercialOfferDetailsPage />);
  const button = await screen.findByRole('button', { name: 'Клиент согласился' });
  expect(button).toBeDisabled();
  expect(screen.getByText('Сначала отметьте отправку.')).toBeInTheDocument();
  unmount();

  auth.isObserver = true;
  mockOffer();
  render(<CommercialOfferDetailsPage />);
  await screen.findByRole('heading', { name: 'Цепочка' });
  expect(screen.queryByRole('button', { name: 'Клиент согласился' })).not.toBeInTheDocument();
});

it('shows the chain with the acceptance and «Счёт: не связан», and revokes in two steps', async () => {
  mockOffer({ stage: 'accepted', acceptedAt: '2026-12-05T10:30:00' });
  mockState({ acceptance: acceptance(), check, payment: unverified });
  const revoked: unknown[] = [];
  server.use(http.post('/api/commercial-offers/5/acceptance/revoke', async ({ request }) => {
    revoked.push(await request.json());
    return HttpResponse.json({ acceptance: null, check: null, payment: unverified });
  }));
  const user = userEvent.setup();
  render(<CommercialOfferDetailsPage />);
  const chain = (await screen.findByRole('heading', { name: 'Цепочка' })).closest('section') as HTMLElement;
  expect(await within(chain).findByText('05.12.2026 13:30')).toBeInTheDocument();
  expect(within(chain).getByText(/Менеджер · 1 из 2 строк/)).toBeInTheDocument();
  expect(within(chain).getByText('Счёт: не связан')).toBeInTheDocument();
  expect(within(chain).getByText('Не сверено')).toBeInTheDocument();
  expect(within(chain).getByText(/Товар 1: 7 из 10/)).toBeInTheDocument();

  await user.click(within(chain).getByRole('button', { name: 'Отменить согласие' }));
  expect(revoked).toHaveLength(0);
  await user.click(within(chain).getByRole('button', { name: 'Да, отменить согласие' }));
  await waitFor(() => expect(revoked).toEqual([{ acceptanceId: 41 }]));
  expect(await within(chain).findByText('Согласия нет')).toBeInTheDocument();
});

it.each([
  ['unverified', 'Не сверено', unverified],
  ['expected', 'Ожидается оплата', { ...unverified, state: 'expected', source: 'Заглушка оплат', reason: 'Счёт выставлен', expectedAmount: 15000 }],
  ['partial', 'Оплачено частично', { ...unverified, state: 'partial', source: 'Заглушка оплат', reason: '', expectedAmount: 15000, paidAmount: 6000 }],
  ['reconciled', 'Оплачено, сверено', { ...unverified, state: 'reconciled', source: 'Заглушка оплат', reason: '', expectedAmount: 15000, paidAmount: 15000 }],
] as [string, string, PaymentStatus][])('renders payment state %s with its label, amounts and source', (state, label, payment) => {
  render(<PaymentStatusView payment={payment} />);
  expect(screen.getByText(label)).toBeInTheDocument();
  expect(screen.getByText(`Источник: ${payment.source}`)).toBeInTheDocument();
  expect(document.querySelector(`[data-payment-state="${state}"]`)).not.toBeNull();
  if (payment.expectedAmount !== null) expect(screen.getByText(/Ожидается\s15\s000,00/)).toBeInTheDocument();
  if (payment.paidAmount !== null) expect(screen.getByText(/Получено\s(6\s000|15\s000),00/)).toBeInTheDocument();
  if (state === 'unverified') expect(screen.queryByText(/Получено/)).not.toBeInTheDocument();
});

it('lists unmatched receipts under the payment status', () => {
  render(<PaymentStatusView payment={{
    ...unverified, state: 'partial', source: 'Заглушка оплат', reason: '', expectedAmount: 15000, paidAmount: 5000,
    unmatchedReceipts: [{ amount: 2500, date: '2026-12-04', purpose: 'Оплата по счёту без номера' }],
  }} />);
  expect(screen.getByText('Несопоставленные поступления')).toBeInTheDocument();
  expect(screen.getByText(/2\s500,00.*2026-12-04.*Оплата по счёту без номера/)).toBeInTheDocument();
});

it('opens and scrolls the check block for ?check=1 and shows agreed vs current, availability, source and date', async () => {
  nav.search = 'check=1';
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  mockOffer({ stage: 'accepted' });
  mockState({ acceptance: acceptance(), check, payment: unverified });
  render(<CommercialOfferDetailsPage />);
  const block = (await screen.findByRole('heading', { name: 'Проверка перед счётом' })).closest('section') as HTMLElement;
  const first = (await within(block).findByText('Товар 1')).closest('li') as HTMLElement;
  expect(within(first).getByText('Цена изменилась')).toBeInTheDocument();
  expect(within(first).getByText('Не хватает на складе')).toBeInTheDocument();
  expect(within(first).getByText('Нужна проверка')).toBeInTheDocument();
  expect(within(first).getByText(/1\s700,00/)).toBeInTheDocument();
  expect(within(first).getByText(/Импорт остатков, обновлено 06\.12 10:00/)).toBeInTheDocument();
  const second = within(block).getByText('Товар 2').closest('li') as HTMLElement;
  expect(within(second).getByText('Склад недоступен')).toBeInTheDocument();
  expect(within(second).getByText('Ответ снабжения: 3 дня')).toBeInTheDocument();
  expect(within(second).getByText(/дата обновления неизвестна/)).toBeInTheDocument();
  await waitFor(() => expect(scroll).toHaveBeenCalled());
});

it('keeps the check block collapsed without ?check=1 and opens it on demand', async () => {
  mockOffer({ stage: 'accepted' });
  mockState({ acceptance: acceptance(), check, payment: unverified });
  const user = userEvent.setup();
  render(<CommercialOfferDetailsPage />);
  const toggle = await screen.findByRole('button', { name: /Проверка перед счётом/ });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('Цена изменилась')).not.toBeInTheDocument();
  await user.click(toggle);
  expect(await screen.findAllByText('Цена изменилась')).not.toHaveLength(0);
});

it('links both companies to the invoice section and explains when 1C is disconnected', async () => {
  nav.search = 'check=1';
  auth.companyId = '00000000000000000000000000000001';
  auth.onec = true;
  mockOffer({ stage: 'accepted' });
  mockState({ acceptance: acceptance(), check, payment: unverified });
  const { unmount } = render(<CommercialOfferDetailsPage />);
  const link = await screen.findByRole('link', { name: 'Открыть «Работу со счётом»' });
  expect(link).toHaveAttribute('href', '/work-with-invoice');
  unmount();

  auth.companyId = 'company-b';
  auth.onec = false;
  mockOffer({ stage: 'accepted' });
  mockState({ acceptance: acceptance(), check, payment: { ...unverified, source: 'Банковские выписки и номер счёта в сделке — сопоставление не настроено' } });
  render(<CommercialOfferDetailsPage />);
  expect(await screen.findByText(/В этой компании 1С не подключена/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Открыть «Работу со счётом»' }))
    .toHaveAttribute('href', '/work-with-invoice?companyId=company-b');
});

it('asks to record the acceptance first when the check is requested without one', async () => {
  nav.search = 'check=1';
  mockOffer();
  mockState({ acceptance: null, check: null, payment: unverified });
  render(<CommercialOfferDetailsPage />);
  expect(await screen.findByText('Проверка появится после записи согласия клиента.')).toBeInTheDocument();
});
