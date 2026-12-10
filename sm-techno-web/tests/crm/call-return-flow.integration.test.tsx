import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { CrmWorkspace } from '@/components/crm-workspace';
import * as api from '@/lib/api';
import type { CrmWorkspaceClient } from '@/lib/types';

const auth = vi.hoisted(() => ({
  user: { id: 7, username: 'operator', role: 'user' as const, fullName: 'Оператор', onecUsername: '', hasOnecPassword: false, isActive: true, createdAt: '', updatedAt: '' },
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ user: auth.user, isAdmin: false }),
}));
vi.mock('@/components/crm/mobile/mobile-crm-workspace', () => ({ MobileCrmWorkspace: () => null }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/components/ui/alert-dialog', () => ({
  AlertDialog: ({ children }: { children: ReactNode }) => <>{children}</>,
  AlertDialogAction: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
  AlertDialogCancel: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
  AlertDialogContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  AlertDialogDescription: ({ children }: { children: ReactNode }) => <>{children}</>,
  AlertDialogFooter: ({ children }: { children: ReactNode }) => <>{children}</>,
  AlertDialogHeader: ({ children }: { children: ReactNode }) => <>{children}</>,
  AlertDialogTitle: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  fetchCrmTabs: vi.fn(),
  fetchPrimaryCrmClients: vi.fn(),
  fetchCrmClients: vi.fn(),
  fetchCrmReminders: vi.fn(),
  fetchCrmSyncStatus: vi.fn(),
  fetchCrmContacts: vi.fn(),
  fetchCrmEvents: vi.fn(),
  fetchCrmClientNote: vi.fn(),
  fetchCrmAudit: vi.fn(),
  fetchCrmSyncConflicts: vi.fn(),
  fetchCrmLinkCandidates: vi.fn(),
  createCrmEvent: vi.fn(),
  fetchCrmClient: vi.fn(),
}));

function client(id: number, name: string, extra: Partial<CrmWorkspaceClient> = {}): CrmWorkspaceClient {
  return {
    id, version: 1, name, documentName: name, fullName: '', inn: '', kpp: '', city: '', website: '', contactPerson: '', email: '', phone: `+7999000000${id}`, notes: '', linkedCounterpartyId: null, syncStatus: 'synced', syncError: '', createdAt: '2026-09-01T09:00:00.000Z', updatedAt: '2026-09-01T09:00:00.000Z', assignment: null, workOwners: [], ...extra,
  };
}

const clients = [
  client(1, 'Вега', { lastContactAt: '2026-12-09T08:30:00Z' }),
  client(2, 'Альфа'),
  client(3, 'Бета', { lastContactAt: '2026-11-01T08:30:00Z' }),
];

beforeEach(() => {
  sessionStorage.clear();
  vi.mocked(api.fetchCrmTabs).mockResolvedValue([{ id: 3, name: 'В работе', systemKind: 'work', sortOrder: 0 }]);
  vi.mocked(api.fetchPrimaryCrmClients).mockResolvedValue({ ownerId: 7, items: clients, orderVersion: 0 });
  vi.mocked(api.fetchCrmClients).mockResolvedValue(clients);
  vi.mocked(api.fetchCrmReminders).mockResolvedValue([]);
  vi.mocked(api.fetchCrmSyncStatus).mockResolvedValue({ status: 'synced', lastSyncAt: new Date().toISOString() });
  vi.mocked(api.fetchCrmContacts).mockResolvedValue([]);
  vi.mocked(api.fetchCrmEvents).mockResolvedValue([]);
  vi.mocked(api.fetchCrmClientNote).mockResolvedValue(null);
  vi.mocked(api.fetchCrmAudit).mockResolvedValue([]);
  vi.mocked(api.fetchCrmSyncConflicts).mockResolvedValue([]);
  vi.mocked(api.fetchCrmLinkCandidates).mockResolvedValue([]);
  vi.mocked(api.createCrmEvent).mockImplementation(async (_id, payload) => ({ ...payload, id: 99, authorUserId: 7, createdAt: '', updatedAt: '' }));
});

const listedNames = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((row) => row.textContent ?? '');

describe('звонок и переход между клиентами на десктопе', () => {
  test('показывает последний контакт и сортирует по давности звонка', async () => {
    const user = userEvent.setup();
    render(<CrmWorkspace />);
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Последний контакт' })).toBeVisible();
    expect(listedNames()[0]).toContain('09.12, 11:30');
    await user.selectOptions(screen.getByLabelText('Сортировка'), 'contact_oldest');
    expect(listedNames().map((text) => ['Альфа', 'Бета', 'Вега'].find((name) => text.includes(name)))).toEqual(['Альфа', 'Бета', 'Вега']);
  });

  test('после звонка из списка открывает карточку этого клиента с фокусом в описании', async () => {
    const user = userEvent.setup();
    render(<CrmWorkspace />);
    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('link', { name: 'Позвонить: +79990000002' }));
    expect(JSON.parse(sessionStorage.getItem('crm-call-pending:unscoped') ?? '{}').clientId).toBe(2);
    act(() => { window.dispatchEvent(new Event('focus')); });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Альфа' })).toBeVisible();
    await waitFor(() => expect(within(dialog).getByPlaceholderText('Что обсудили и о чём договорились?')).toHaveFocus());
    expect(sessionStorage.getItem('crm-call-pending:unscoped')).toBeNull();
  });

  test('«Сохранить и следующий» идёт по снимку списка, а на последнем возвращает к списку с сообщением', async () => {
    const user = userEvent.setup();
    render(<CrmWorkspace />);
    const table = await screen.findByRole('table');
    // Снимок берётся из порядка на момент открытия: Вега, Альфа, Бета.
    await user.click(within(table).getByRole('button', { name: 'Альфа' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Предыдущий клиент' })).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: 'Звонки и напоминания' }));
    await user.type(within(dialog).getByPlaceholderText('Что обсудили и о чём договорились?'), 'Договорились о цене');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить и следующий' }));
    expect(api.createCrmEvent).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('heading', { name: 'Бета' })).toBeVisible());

    dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Следующий клиент' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Звонки и напоминания' }));
    await user.type(within(dialog).getByPlaceholderText('Что обсудили и о чём договорились?'), 'Перезвонить завтра');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить и вернуться к списку' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('Это был последний клиент в списке')).toBeVisible();
  });

  test('стрелки листают клиентов без возврата к списку', async () => {
    const user = userEvent.setup();
    render(<CrmWorkspace />);
    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Вега' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Предыдущий клиент' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Следующий клиент' }));
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('heading', { name: 'Альфа' })).toBeVisible());
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Предыдущий клиент' }));
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('heading', { name: 'Вега' })).toBeVisible());
  });
});
