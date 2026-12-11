import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrmWorkspace } from '@/components/crm-workspace';
import * as api from '@/lib/api';
import type { CrmWorkspaceClient } from '@/lib/types';

const auth = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  mobile: false,
}));

vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.state }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => auth.mobile }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  requestJsonWithInit: vi.fn(),
  fetchCrmClient: vi.fn(),
  fetchPrimaryCrmClients: vi.fn(),
  fetchCrmReminders: vi.fn(),
  fetchCrmContacts: vi.fn(),
  fetchCrmEvents: vi.fn(),
  fetchCrmClientNote: vi.fn(),
  fetchCrmAudit: vi.fn(),
  fetchCrmSyncConflicts: vi.fn(),
  fetchCrmLinkCandidates: vi.fn(),
}));

const client = {
  id: 42, version: 1, name: 'Север', documentName: 'ООО Север', fullName: '', inn: '', kpp: '', city: '', website: '', contactPerson: '',
  email: '', phone: '+79990000042', notes: '', linkedCounterpartyId: null, syncStatus: 'local', syncError: '',
  createdAt: '2026-09-01T09:00:00.000Z', updatedAt: '2026-09-01T09:00:00.000Z', assignment: null, workOwners: [],
} as unknown as CrmWorkspaceClient;

const managerReminder = {
  id: 5, clientId: 42, dueAt: '2026-12-12T06:00:00Z', status: 'active', createdAt: '', completedAt: '', cancelledAt: '', updatedAt: '2026-12-10T08:00:00Z',
};

function signIn(company: { id: string; isLegacy: boolean }, role: 'admin' | 'user' = 'admin') {
  const admin = role === 'admin';
  auth.state = {
    user: { id: 1, username: 'admin', role, fullName: 'Админ' },
    isAdmin: admin, isObserver: false, canViewAdminData: admin,
    company: { ...company, capabilities: { onec: company.isLegacy } }, companyId: company.id,
  };
}

beforeEach(() => {
  auth.mobile = false;
  vi.mocked(api.fetchCrmClient).mockResolvedValue(client);
  vi.mocked(api.fetchCrmReminders).mockResolvedValue([]);
  vi.mocked(api.fetchCrmContacts).mockResolvedValue([]);
  vi.mocked(api.fetchCrmEvents).mockResolvedValue([]);
  vi.mocked(api.fetchCrmClientNote).mockResolvedValue(null);
  vi.mocked(api.fetchCrmAudit).mockResolvedValue([]);
  vi.mocked(api.fetchCrmSyncConflicts).mockResolvedValue([]);
  vi.mocked(api.fetchCrmLinkCandidates).mockResolvedValue([]);
  // Очередь распределения подменяем, остальные запросы карточки идут как обычно (в тестовом окружении без сети).
  vi.mocked(api.requestJsonWithInit).mockImplementation(async (path, init, fallback) => {
    if (path === '/api/crm/queue') {
      return {
        items: [{ id: 42, name: 'Север', city: null, region: null, managerId: 7, released: 0 }],
        managers: [{ id: 7, name: 'Анна' }, { id: 8, name: 'Борис' }],
        locations: [],
      } as never;
    }
    return (await vi.importActual<typeof import('@/lib/api')>('@/lib/api')).requestJsonWithInit(path, init, fallback);
  });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.clearAllMocks();
});

describe('карточка клиента по прямой ссылке', () => {
  it('SIRNICE /crm?client=ID: админ видит ответственного и «Передать»', async () => {
    signIn({ id: 'sirnice', isLegacy: false });
    window.history.replaceState(null, '', '/crm?client=42');
    render(<CrmWorkspace />);
    expect(await screen.findByText('Анна')).toBeInTheDocument();
    expect(screen.getByText(/Ответственный:/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Передать' })).toBeInTheDocument();
  });

  it('SIRNICE: админ видит ближайший перезвон ответственного менеджера, а не «Активных напоминаний нет»', async () => {
    signIn({ id: 'sirnice', isLegacy: false });
    vi.mocked(api.fetchCrmReminders).mockImplementation(async (ownerId) => (ownerId === 7 ? [managerReminder] : []));
    window.history.replaceState(null, '', '/crm?client=42');
    render(<CrmWorkspace />);
    await screen.findByText('Анна');
    await waitFor(() => expect(api.fetchCrmReminders).toHaveBeenCalledWith(7));
    expect((await screen.findAllByText('12.12.2026, 09:00 МСК')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Активных напоминаний нет')).not.toBeInTheDocument();
  });

  it('SIRNICE на телефоне: «Ответственный» и «Передать» есть в шапке', async () => {
    auth.mobile = true;
    signIn({ id: 'sirnice', isLegacy: false });
    window.history.replaceState(null, '', '/crm?client=42');
    render(<CrmWorkspace />);
    expect(await screen.findByText('Анна')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Передать' })).toBeInTheDocument();
  });

  it('SIRNICE: менеджер видит себя ответственным без «Передать»', async () => {
    signIn({ id: 'sirnice', isLegacy: false }, 'user');
    window.history.replaceState(null, '', '/crm?client=42');
    render(<CrmWorkspace />);
    expect(await screen.findByText(/Ответственный:/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Передать' })).not.toBeInTheDocument();
    expect(api.requestJsonWithInit).not.toHaveBeenCalledWith('/api/crm/queue', expect.anything(), expect.anything());
  });

  it('СМ ТЕХНО /crm?documents=ID&section=overview: админ видит ответственного из первичного списка', async () => {
    signIn({ id: 'sm-techno', isLegacy: true });
    vi.mocked(api.fetchPrimaryCrmClients).mockResolvedValue({
      ownerId: 1, orderVersion: 0, items: [{ ...client, workOwners: [{ userId: 7, fullName: 'Анна' }] }],
    } as Awaited<ReturnType<typeof api.fetchPrimaryCrmClients>>);
    window.history.replaceState(null, '', '/crm?documents=42&section=overview');
    render(<CrmWorkspace />);
    expect(await screen.findByText('Анна')).toBeInTheDocument();
    expect(screen.getByText(/Ответственный:/)).toBeInTheDocument();
    await waitFor(() => expect(api.fetchCrmReminders).toHaveBeenCalledWith(7));
  });
});
