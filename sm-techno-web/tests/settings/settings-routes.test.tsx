import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  isAdmin: true,
  companyId: '00000000000000000000000000000001',
  platformAdmin: true,
  refreshUser: vi.fn(async () => undefined),
  push: vi.fn(),
  usersProps: null as Record<string, unknown> | null,
  onecProps: null as Record<string, unknown> | null,
}));

const api = vi.hoisted(() => ({
  fetchUsers: vi.fn(async () => []),
  createAppUser: vi.fn(),
  updateAppUser: vi.fn(async (id: number) => ({ id })),
  deleteAppUser: vi.fn(),
  revealAppPassword: vi.fn(),
  revealOneCPassword: vi.fn(),
  fetchSystemSettings: vi.fn(),
  fetchOrganizations: vi.fn(async () => []),
  saveSystemSettings: vi.fn(),
  testOneCAccess: vi.fn(async () => ({ counterparties: 1, organizations: 1 })),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings',
  useRouter: () => ({ push: state.push, replace: vi.fn() }),
}));
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    isAdmin: state.isAdmin,
    isOwner: false,
    companyId: state.companyId,
    company: { id: state.companyId, capabilities: { onec: state.companyId === primary } },
    companies: [
      { id: primary, name: 'СМ ТЕХНО', role: state.platformAdmin ? 'admin' : 'observer' },
      { id: 'tenant-company', name: 'SIRNICE', role: 'admin' },
      { id: 'new-company', name: 'Новая компания', role: 'admin' },
    ],
    user: { id: 7 },
    refreshUser: state.refreshUser,
  }),
}));
vi.mock('@/components/settings/users/users-settings', () => ({
  UsersSettings: (props: Record<string, unknown>) => {
    state.usersProps = props;
    return <div>users-screen</div>;
  },
}));
vi.mock('@/components/settings/onec/onec-settings', () => ({
  OneCSettings: (props: Record<string, unknown>) => {
    state.onecProps = props;
    return <div>onec-screen</div>;
  },
}));
vi.mock('@/lib/api', () => api);

import OneCSettingsPage from '@/app/settings/onec/page';
import UsersSettingsPage from '@/app/settings/users/page';

const primary = '00000000000000000000000000000001';

describe('Settings route wiring', () => {
  beforeEach(() => {
    state.isAdmin = true;
    state.companyId = primary;
    state.platformAdmin = true;
    state.usersProps = null;
    state.onecProps = null;
    vi.clearAllMocks();
  });

  test.each([primary, 'tenant-company', 'new-company'])(
    'keeps one editor, shared accounts and company-specific mail in %s', async (id) => {
      state.companyId = id;
      render(<UsersSettingsPage />);
      expect(screen.getByText('users-screen')).toBeInTheDocument();
      expect(state.usersProps).toMatchObject({
        readOnly: false, defaultCompanyId: id, currentUserId: 7,
        incomingMailScope: { activeCompanyId: id },
        managedCompanies: [{ id: primary }, { id: 'tenant-company' }, { id: 'new-company' }],
      });
      const props = state.usersProps as unknown as import(
        '@/components/settings/users/users-settings'
      ).UsersSettingsProps;
      await props.loadUsers();
      expect(api.fetchUsers).toHaveBeenCalledWith(primary);
      const update = { fullName: 'Администратор', isActive: true, onecUsername: '' };
      await props.updateUser(7, update);
      expect(api.updateAppUser).toHaveBeenCalledWith(7, update, primary);
      expect(state.refreshUser).toHaveBeenCalledTimes(1);
      await props.revealAppPassword(8);
      await props.revealOnecPassword(8);
      await props.deleteUser(8);
      for (const call of [api.revealAppPassword, api.revealOneCPassword, api.deleteAppUser]) {
        expect(call).toHaveBeenCalledWith(8, primary);
      }
      props.onBack?.();
      expect(state.push).toHaveBeenCalledWith('/settings?companyId=' + id);
    },
  );

  test('keeps a company-only admin in the local directory with access to membership management', async () => {
    state.companyId = 'new-company';
    state.platformAdmin = false;
    render(<UsersSettingsPage />);
    expect(state.usersProps).toMatchObject({
      readOnly: true, membershipHref: '/settings/companies?companyId=new-company',
    });
    const loadUsers = state.usersProps?.loadUsers as () => Promise<unknown>;
    await loadUsers();
    expect(api.fetchUsers).toHaveBeenCalledWith('new-company');
  });

  test('uses the same 1C screen without enabling edits when disconnected', () => {
    state.companyId = 'new-company';
    render(<OneCSettingsPage />);
    expect(state.onecProps).toMatchObject({
      readOnly: true, disconnected: true, backHref: '/settings?companyId=new-company',
    });
  });

  test('wires global 1C settings and tests the existing saved connection without a payload', async () => {
    render(<OneCSettingsPage />);

    expect(screen.getByText('onec-screen')).toBeInTheDocument();
    expect(state.onecProps).toMatchObject({
      loadSettings: api.fetchSystemSettings,
      loadOrganizations: api.fetchOrganizations,
      saveSettings: api.saveSystemSettings,
    });
    const testConnection = state.onecProps
      ?.testConnection as () => Promise<unknown>;
    await testConnection();
    expect(api.testOneCAccess).toHaveBeenCalledWith();
  });

  test('keeps both child screens behind the admin gate', () => {
    state.isAdmin = false;
    const users = render(<UsersSettingsPage />);
    expect(
      screen.getByText(/доступен только администратору/i),
    ).toBeInTheDocument();
    expect(state.usersProps).toBeNull();
    users.unmount();

    render(<OneCSettingsPage />);
    expect(
      screen.getByText(/доступен только администратору/i),
    ).toBeInTheDocument();
    expect(state.onecProps).toBeNull();
  });
});
