import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MailUnreadBadge } from '@/components/crm/mail-unread-badge';

const state = vi.hoisted(() => ({ companyId: 'company-a', userId: 7 }));
const pathname = vi.hoisted(() => ({ value: '/crm' }));
vi.mock('next/navigation', () => ({ usePathname: () => pathname.value }));
vi.mock('@/components/auth-provider', () => ({ useAuth: () => ({ companyId: state.companyId, user: { id: state.userId } }) }));

const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });
beforeEach(() => {
  state.companyId = 'company-a';
  state.userId = 7;
  pathname.value = '/crm';
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn());
});

it('preserves the last count and marks it stale when the same mailbox becomes unavailable', async () => {
  const fetchMock = vi.mocked(fetch);
  fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'ok', accountId: 'account-a', count: 4 }) as Response);
  fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'unavailable', accountId: 'account-a', count: null }) as Response);
  render(<MailUnreadBadge />);
  expect(await screen.findByLabelText('Непрочитанных писем: 4')).toBeInTheDocument();
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(await screen.findByLabelText('Непрочитанных писем: 4, данные устарели')).toBeInTheDocument();
});

it('discards an in-flight result after the active company changes', async () => {
  let resolveOld!: (value: Response) => void;
  const fetchMock = vi.mocked(fetch);
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveOld = resolve; }));
  fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'unconfigured', accountId: null, count: null }) as Response);
  const view = render(<MailUnreadBadge />);
  await waitFor(() => expect(resolveOld).toBeTypeOf('function'));
  state.companyId = 'company-b';
  view.rerender(<MailUnreadBadge />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  await act(async () => { resolveOld(jsonResponse({ status: 'ok', accountId: 'account-a', count: 9 }) as Response); });
  expect(screen.queryByLabelText(/Непрочитанных писем/)).toBeNull();
});

it('shows a connection warning on the first unavailable response without treating it as zero', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ status: 'unavailable', accountId: 'account-a', count: null }) as Response);
  render(<MailUnreadBadge />);
  expect(await screen.findByLabelText('Связь с почтой недоступна')).toHaveTextContent('!');
});

it('clears the private count when the current request loses authentication or company access', async () => {
  const fetchMock = vi.mocked(fetch);
  fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'ok', accountId: 'account-a', count: 4 }) as Response);
  fetchMock.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ detail: 'Компания недоступна.' }) } as Response);
  render(<MailUnreadBadge />);
  expect(await screen.findByLabelText('Непрочитанных писем: 4')).toBeInTheDocument();
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(screen.queryByLabelText(/Непрочитанных писем|Связь с почтой/)).toBeNull());
});

it('does not poll the mailbox while the mail section is open and refreshes after leaving it', async () => {
  pathname.value = '/crm/mail';
  const fetchMock = vi.mocked(fetch);
  fetchMock.mockResolvedValue(jsonResponse({ status: 'ok', accountId: 'account-a', count: 3 }) as Response);
  const view = render(<MailUnreadBadge />);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(fetchMock).not.toHaveBeenCalled();
  pathname.value = '/crm/clients';
  view.rerender(<MailUnreadBadge />);
  expect(await screen.findByLabelText('Непрочитанных писем: 3')).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
