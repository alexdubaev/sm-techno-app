import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const SIRNICE_ID = '11111111111111111111111111111111';
const MAIN_ID = '00000000000000000000000000000001';
const state = vi.hoisted(() => ({ companyId: '', onec: true, pathname: '/stock', companies: true }));
const selectCompany = vi.hoisted(() => vi.fn());
const dueReminders = vi.hoisted(() => vi.fn(async () => [] as unknown[]));

const mainCompany = { id: MAIN_ID, name: 'СМ ТЕХНО', role: 'admin', isLegacy: true, timezone: 'Europe/Moscow', capabilities: { onec: true } };
const sirnice = { id: SIRNICE_ID, name: 'SIRNICE', role: 'admin', isLegacy: false, timezone: 'Europe/Moscow', capabilities: { onec: false } };

vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    user: { id: 7, username: 'owner', fullName: 'Владелец', role: 'admin', onecUsername: '', hasOnecPassword: false, isActive: true, createdAt: '', updatedAt: '' },
    isAdmin: true,
    isObserver: false,
    company: state.onec ? mainCompany : sirnice,
    companies: state.companies ? [mainCompany, sirnice] : [],
    selectCompany,
    logout: vi.fn(async () => undefined),
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  fetchCurrentUserDueCrmReminders: dueReminders,
}));

import { AppShell } from '@/components/app-shell';
import { resetSeenRemindersForTests } from '@/components/navigation/seen-reminders';

function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
}

beforeEach(() => {
  Object.assign(state, { onec: true, pathname: '/stock', companies: true });
  selectCompany.mockClear();
  dueReminders.mockReset();
  dueReminders.mockResolvedValue([]);
  resetSeenRemindersForTests();
  setVisibility('visible');
});

const reminder = { id: 3, updatedAt: '2026-12-10T05:00:00', dueAt: '2026-12-10T06:00:00Z', clientLabel: 'ООО Ромашка' };

describe('AppShell company awareness', () => {
  it('shows a due reminder once across page changes and names the company', async () => {
    state.onec = false;
    dueReminders.mockResolvedValue([reminder]);
    const first = render(<AppShell><p>страница</p></AppShell>);
    expect(await screen.findByText('Напоминание · SIRNICE')).toBeVisible();
    first.unmount();
    document.body.innerHTML = '';
    render(<AppShell><p>другая страница</p></AppShell>);
    await waitFor(() => expect(dueReminders).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Напоминание · SIRNICE')).not.toBeInTheDocument();
  });

  it('does not poll reminders while the tab is hidden', async () => {
    setVisibility('hidden');
    vi.useFakeTimers();
    try {
      render(<AppShell><p>страница</p></AppShell>);
      await act(async () => { await vi.advanceTimersByTimeAsync(130_000); });
      expect(dueReminders).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts the company name into the tab title', () => {
    state.onec = false;
    render(<AppShell><p>страница</p></AppShell>);
    expect(document.title).toBe('SIRNICE — локальный прайс и заказы');
  });

  it('hides 1C-only sections in a company without 1C and keeps the rest', () => {
    state.onec = false;
    render(<AppShell><p>страница</p></AppShell>);
    for (const name of ['Работа со счетом', 'Заказы', 'Справочники']) {
      expect(screen.queryByRole('link', { name, hidden: true })).not.toBeInTheDocument();
    }
    for (const name of ['Работа с прайсом', 'Журнал КП', 'Документы']) {
      expect(screen.getAllByRole('link', { name, hidden: true }).length).toBeGreaterThan(0);
    }
  });

  it('keeps 1C sections in the main company', () => {
    render(<AppShell><p>страница</p></AppShell>);
    for (const name of ['Работа со счетом', 'Заказы', 'Справочники']) {
      expect(screen.getAllByRole('link', { name, hidden: true }).length).toBeGreaterThan(0);
    }
  });

  it('lets the user switch company from the mobile More menu when there are two', async () => {
    render(<AppShell><p>страница</p></AppShell>);
    await userEvent.click(screen.getByRole('button', { name: 'Ещё' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Компания' }), SIRNICE_ID);
    expect(selectCompany).toHaveBeenCalledWith(SIRNICE_ID);
  });

  it('shows no company switch with a single company', async () => {
    state.companies = false;
    render(<AppShell><p>страница</p></AppShell>);
    await userEvent.click(screen.getByRole('button', { name: 'Ещё' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
  });
});
