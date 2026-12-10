import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MailInboxHost, MailScreen } from '@/components/crm/mail-workspace';
import { ApiRequestError } from '@/lib/api';

const state = vi.hoisted(() => ({ companyId: 'company-a', userId: 7, pathname: '/crm/mail', request: vi.fn(), extraCompany: false }));
vi.mock('next/navigation', () => ({ usePathname: () => state.pathname }));
vi.mock('@/hooks/use-ui-theme', () => ({ useUiTheme: () => 'glassy' }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    companyId: state.companyId, user: { id: state.userId }, selectCompany: vi.fn(),
    company: { id: state.companyId, name: 'Компания', role: 'manager' },
    companies: [{ id: state.companyId, name: 'Компания', role: 'manager' }, ...(state.extraCompany ? [{ id: 'company-b', name: 'Вторая', role: 'manager' }] : [])],
  }),
}));
vi.mock('@/lib/mail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mail')>()),
  mailRequest: (...args: unknown[]) => state.request(...args),
}));

const launch = { ticket: 'synthetic-ticket', launchUrl: 'https://mail.example.test/webmail/' };
const calls = (path: string) => state.request.mock.calls.filter(([called]) => called === path);
const frame = () => document.querySelector('iframe');
const markReady = () => act(() => {
  window.dispatchEvent(new MessageEvent('message', {
    data: { type: 'sm-techno-mail', status: 'ready' }, origin: 'https://mail.example.test', source: frame()!.contentWindow,
  }));
});

beforeEach(() => {
  state.companyId = 'company-a';
  state.userId = 7;
  state.pathname = '/crm/mail';
  state.extraCompany = false;
  state.request = vi.fn(async (path: string) => {
    if (path === '/launch') return launch;
    throw new Error(`unexpected ${path}`);
  });
  vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('starts the mailbox without asking for the account first', async () => {
  render(<MailScreen mode="inbox" />);
  await waitFor(() => expect(calls('/launch')).toHaveLength(1));
  expect(calls('/account')).toHaveLength(0);
  expect(screen.getByText('Открываем почту…')).toBeInTheDocument();
  expect(frame()).not.toBeNull();
});

it('shows the not-connected message from the launch answer', async () => {
  state.request.mockRejectedValueOnce(new ApiRequestError('Почтовый ящик не подключён.', 404));
  render(<MailScreen mode="inbox" />);
  expect(await screen.findByText('Почтовый ящик не подключён.')).toBeInTheDocument();
  expect(screen.getByText(/Настройки → Почта/)).toBeInTheDocument();
  expect(frame()).toBeNull();
  expect(calls('/account')).toHaveLength(0);
});

it('keeps the live frame when the route leaves the mail page and shows it again without a new launch', async () => {
  const view = render(<MailInboxHost />);
  await waitFor(() => expect(calls('/launch')).toHaveLength(1));
  const first = frame();
  markReady();
  state.pathname = '/crm/clients';
  view.rerender(<MailInboxHost />);
  expect(frame()).toBe(first);
  expect(first!.closest('.hidden')).not.toBeNull();
  expect(document.querySelector('.crm-mail-inbox')).toBeNull();
  state.pathname = '/crm/mail';
  view.rerender(<MailInboxHost />);
  expect(frame()).toBe(first);
  expect(first!.closest('.hidden')).toBeNull();
  expect(document.querySelector('.crm-mail-inbox')).not.toBeNull();
  expect(calls('/launch')).toHaveLength(1);
});

it('does not start mail on pages that never opened it', () => {
  state.pathname = '/crm';
  render(<MailInboxHost />);
  expect(state.request).not.toHaveBeenCalled();
  expect(frame()).toBeNull();
});

it('destroys the frame on a company change and when the user signs out', async () => {
  state.pathname = '/crm/mail';
  const view = render(<MailInboxHost />);
  await waitFor(() => expect(calls('/launch')).toHaveLength(1));
  state.pathname = '/crm/clients';
  state.companyId = 'company-b';
  view.rerender(<MailInboxHost />);
  expect(frame()).toBeNull();
  state.companyId = 'company-a';
  view.rerender(<MailInboxHost />);
  expect(frame()).toBeNull();
  state.pathname = '/crm/mail';
  view.rerender(<MailInboxHost />);
  await waitFor(() => expect(calls('/launch')).toHaveLength(2));
  state.userId = 0;
  view.rerender(<MailInboxHost />);
  expect(frame()).toBeNull();
});

it('starts a plain new launch when mail was hidden longer than the Roundcube session', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const view = render(<MailInboxHost />);
  await vi.waitFor(() => expect(calls('/launch')).toHaveLength(1));
  markReady();
  state.pathname = '/crm/clients';
  view.rerender(<MailInboxHost />);
  await act(async () => { vi.advanceTimersByTime(14 * 60_000); });
  expect(frame()).not.toBeNull();
  await act(async () => { vi.advanceTimersByTime(2 * 60_000); });
  expect(frame()).toBeNull();
  state.pathname = '/crm/mail';
  view.rerender(<MailInboxHost />);
  await vi.waitFor(() => expect(calls('/launch')).toHaveLength(2));
  expect(frame()).not.toBeNull();
  expect(screen.queryByText('Не удалось открыть почту.')).toBeNull();
});

it('hides its own company select on the inbox from md up (the CRM menu already has one) but keeps it in settings', async () => {
  state.extraCompany = true;
  const { unmount } = render(<MailScreen mode="inbox" />);
  expect(screen.getByLabelText('Компания').closest('label')).toHaveClass('md:hidden');
  unmount();
  render(<MailScreen mode="settings" />);
  expect(screen.getByLabelText('Компания').closest('label')).not.toHaveClass('md:hidden');
});
