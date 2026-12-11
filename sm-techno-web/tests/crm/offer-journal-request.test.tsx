import { render, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import CommercialOfferDetailsPage from '@/app/commercial-offers/[id]/page';
import CommercialOffersPage from '@/app/commercial-offers/page';
import { server } from '../auth/server';

const nav = vi.hoisted(() => ({ search: '' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '5' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
const auth = vi.hoisted(() => ({ companyId: '', isObserver: false }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: auth.companyId, isAdmin: false, isObserver: auth.isObserver, user: { id: 2 } }),
}));
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

const offer = (id: number, over: Record<string, unknown> = {}) => ({
  id, number: `КП-${id}`, clientSource: 'local', counterpartyId: null, crmClientId: 7, clientName: 'ООО Ромашка',
  offerDate: '2026-12-05', status: 'Создано', sentAt: '', sentTo: '', sourceFilename: '', notes: '', lineCount: 1,
  totalAmount: 100, createdByName: 'Менеджер', createdByUsername: 'm', createdAt: '2026-12-05T09:00:00',
  updatedAt: '2026-12-05T09:00:00', hasSourceFile: false, requestId: null, requestNumber: null, ...over,
});

beforeEach(() => {
  nav.search = '';
  auth.companyId = 'company-b';
  auth.isObserver = false;
  window.matchMedia = window.matchMedia ?? (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
});

it('links the request number from the journal with the company context and shows a dash for old offers', async () => {
  server.use(http.get('/api/commercial-offers', () => HttpResponse.json({
    items: [offer(1, { requestId: 10, requestNumber: 'SRN-0010' }), offer(2)],
  })));
  render(<CommercialOffersPage />);
  expect(await screen.findByRole('columnheader', { name: /Заявка/ })).toBeInTheDocument();
  const rows = (await screen.findAllByRole('row')).filter((row) => within(row).queryByText(/^КП-\d$/));
  expect(rows).toHaveLength(2);
  const links = within(rows[0]).getAllByRole('link', { name: /SRN-0010/ });
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    expect(link).toHaveAttribute('href', '/requests?request=10&companyId=company-b');
  }
  expect(within(rows[1]).getByText('—')).toBeInTheDocument();
  expect(within(rows[1]).queryByRole('link', { name: /Заявка|-00/ })).not.toBeInTheDocument();
});

it('shows the request link and the saved notice on the offer card', async () => {
  nav.search = 'saved=1';
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({
    offer: offer(5, { requestId: 10, requestNumber: 'SRN-0010' }), lines: [],
  })));
  render(<CommercialOfferDetailsPage />);
  expect(await screen.findByText('КП сохранено в журнале. Клиенту не отправлено.')).toBeInTheDocument();
  const link = screen.getByRole('link', { name: 'Заявка SRN-0010' });
  expect(link).toHaveAttribute('href', '/requests?request=10&companyId=company-b');
  expect(screen.getByRole('link', { name: 'Вернуться к заявке' })).toHaveAttribute('href', '/requests?request=10&companyId=company-b');
});

it('does not show request links or the saved notice for an offer without a request', async () => {
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({ offer: offer(5), lines: [] })));
  render(<CommercialOfferDetailsPage />);
  expect(await screen.findByText('КП КП-5')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Заявка/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Вернуться к заявке' })).not.toBeInTheDocument();
});

it('from=crm adds «К очереди» and keeps the mark on the request links', async () => {
  nav.search = 'saved=1&from=crm';
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({
    offer: offer(5, { requestId: 10, requestNumber: 'SRN-0010' }), lines: [],
  })));
  render(<CommercialOfferDetailsPage />);
  const queue = await screen.findByRole('link', { name: 'К очереди' });
  expect(queue).toHaveAttribute('href', '/crm?queue=all&companyId=company-b');
  expect(screen.getByRole('link', { name: 'Вернуться к заявке' })).toHaveAttribute('href', '/requests?request=10&from=crm&companyId=company-b');
  expect(screen.getByRole('link', { name: 'Заявка SRN-0010' })).toHaveAttribute('href', '/requests?request=10&from=crm&companyId=company-b');
});

it('without from=crm there is no «К очереди»', async () => {
  server.use(http.get('/api/commercial-offers/5', () => HttpResponse.json({ offer: offer(5), lines: [] })));
  render(<CommercialOfferDetailsPage />);
  expect(await screen.findByText('КП КП-5')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'К очереди' })).not.toBeInTheDocument();
});

it('closes an accepted offer as won and offers no «Выиграно» for a sent one', async () => {
  const user = (await import('@testing-library/user-event')).default.setup();
  const posted: unknown[] = [];
  server.use(
    http.get('/api/commercial-offers/5', () => HttpResponse.json({
      offer: offer(5, { stage: 'accepted', status: 'Отправлено', sentAt: '2026-12-05T10:00:00', canWrite: true, closure: null }), lines: [],
    })),
    http.post('/api/commercial-offers/5/close', async ({ request }) => {
      posted.push(await request.json());
      return HttpResponse.json({ offer: offer(5, { stage: 'closed', closure: { reason: 'won', note: '', closedAt: '2026-12-06T10:00:00', closedByName: 'М' } }) });
    }),
    http.get('/api/commercial-offers/5/acceptance', () => HttpResponse.json({ acceptance: null, check: null, payment: { state: 'unverified', reason: '', source: '', expectedAmount: null, paidAmount: null, unmatchedReceipts: [] } })),
  );
  render(<CommercialOfferDetailsPage />);
  await user.click(await screen.findByRole('button', { name: 'Закрыть КП' }));
  await user.click(screen.getByRole('button', { name: 'Выиграно / счёт выставлен' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Закрыть КП' }));
  await vi.waitFor(() => expect(posted).toEqual([{ reason: 'won', note: '' }]));
});
