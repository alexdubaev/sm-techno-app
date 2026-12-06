import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
const auth = vi.hoisted(() => ({ isObserver: false }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: 'company-b', isAdmin: false, isObserver: auth.isObserver, user: { id: 2 }, company: { role: 'user' } }),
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
