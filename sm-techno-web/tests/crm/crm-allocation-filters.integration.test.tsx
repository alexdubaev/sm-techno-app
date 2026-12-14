import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';

import { CrmWorkspace } from '@/components/crm-workspace';
import * as api from '@/lib/api';

vi.mock('@/lib/api', { spy: true });
const viewport = vi.hoisted(() => ({ isMobile: false }));
const auth = vi.hoisted(() => ({
  user: { id: 1, username: 'admin', role: 'admin' as const, fullName: 'Администратор', onecUsername: '', hasOnecPassword: false, hasRecoverableAppPassword: false, isActive: true, createdAt: '', updatedAt: '' },
  isAdmin: true,
  company: { id: 'sirnice', name: 'SIRNICE', isLegacy: false, capabilities: { onec: false } },
}));
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => viewport.isMobile }));

function renderWorkspace(isMobile = false) {
  viewport.isMobile = isMobile;
  const items = [
    { id: 1, name: 'Свободный клиент', city: 'Казань', region: 'Татарстан', managerId: null, released: 0 },
    { id: 2, name: 'Клиент Ольги в Казани', city: 'Казань', region: ' татарстан ', managerId: 20, released: 0 },
    { id: 3, name: 'Клиент Ивана в Казани', city: 'Казань', region: 'Татарстан', managerId: 21, released: 0 },
    { id: 4, name: 'Клиент Ольги в Омске', city: 'Омск', region: 'Омская область', managerId: 20, released: 0 },
  ];
  vi.mocked(api.requestJsonWithInit).mockResolvedValue({
    items,
    locations: ['Казань', 'Татарстан', 'татарстан', 'Омск', 'Омская область'],
    managers: [{ id: 20, name: 'Ольга' }, { id: 21, name: 'Иван' }],
  });
  vi.mocked(api.fetchUsers).mockResolvedValue([auth.user]);
  vi.mocked(api.fetchCrmTabs).mockResolvedValue([{ id: 17, name: 'Обзвон', systemKind: 'work', sortOrder: 0 }]);
  vi.mocked(api.fetchPrimaryCrmArchive).mockResolvedValue({ items: [], activeCount: items.length, archivedCount: 0 });
  vi.mocked(api.fetchCrmReminders).mockResolvedValue([]);
  vi.mocked(api.fetchPrimaryCrmClients).mockResolvedValue({
    ownerId: 1,
    orderVersion: 0,
    items: items.map(({ id, name, city, region }) => ({
      id, name, city, region, documentName: name, fullName: name, version: 1,
      inn: '', kpp: '', website: '', contactPerson: '', email: '', phone: '',
      notes: '', linkedCounterpartyId: null, syncStatus: 'local', syncError: '',
      createdAt: '', updatedAt: '', assignment: null, workOwners: [],
    })),
  });

  render(<CrmWorkspace />);
}

function mobile() {
  return within(document.querySelector('[data-mobile-crm-workspace]') as HTMLElement);
}

test('combines allocation status, manager, region and search in the admin client list', async () => {
  const user = userEvent.setup();
  renderWorkspace();

  await screen.findByRole('table');
  const desktopSync = screen.getAllByLabelText('Синхронизация').find(
    (select) => !select.closest('[data-mobile-crm-workspace]'),
  );
  expect(desktopSync).toHaveValue('all');
  const status = screen.getByLabelText('Закрепление', { exact: true });
  const manager = await screen.findByLabelText('Менеджер', { exact: true });
  const location = screen.getByRole('combobox', { name: 'Город или регион' });
  const results = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((row) => row.textContent);

  expect(results()[0]).toContain('Свободный клиент');
  const unassignedRow = within(screen.getByRole('row', { name: /Свободный клиент/ }));
  await user.click(await unassignedRow.findByText('Закрепление', { exact: true }));
  await user.selectOptions(unassignedRow.getByRole('combobox', { name: /Ответственный за/ }), '20');
  expect(unassignedRow.getByRole('button', { name: /^Назначить$/ })).toBeEnabled();
  expect(status).toHaveValue('all');
  await user.selectOptions(manager, '20');
  expect(status).toHaveValue('assigned');
  expect(results()).toEqual([expect.stringContaining('Клиент Ольги в Казани'), expect.stringContaining('Клиент Ольги в Омске')]);

  await user.selectOptions(location, 'татарстан');
  expect(results()).toEqual([expect.stringContaining('Клиент Ольги в Казани')]);
  await user.type(screen.getByRole('textbox', { name: 'Поиск клиентов' }), 'Иван');
  expect(screen.getAllByText('Клиенты не найдены').length).toBeGreaterThan(0);
  await user.clear(screen.getByRole('textbox', { name: 'Поиск клиентов' }));
  await user.selectOptions(status, 'free');
  expect(manager).toHaveValue('');
  expect(results()).toEqual([expect.stringContaining('Свободный клиент')]);
  await user.selectOptions(status, 'all');
  expect(results()).toHaveLength(3);
  expect(results()[2]).toContain('Клиент Ивана в Казани');
  await user.selectOptions(location, 'омск');
  expect(results()).toEqual([expect.stringContaining('Клиент Ольги в Омске')]);
});

test('SIRNICE uses the common mobile sheet while retaining its allocation and upload actions', async () => {
  const user = userEvent.setup();
  renderWorkspace(true);
  await waitFor(() => expect(mobile().getAllByRole('article')).toHaveLength(4));
  const filter = mobile().getByRole('button', { name: 'Фильтры и сортировка' });
  await user.click(filter);
  const sheet = within(await screen.findByRole('dialog', { name: 'Фильтры и сортировка' }));
  await user.selectOptions(sheet.getByLabelText('Менеджер'), '20');
  await user.selectOptions(sheet.getByLabelText('Город или регион'), 'татарстан');
  expect(mobile().getAllByRole('article', { hidden: true })).toHaveLength(4);
  await user.click(sheet.getByRole('button', { name: 'Показать 1 клиента' }));
  expect(mobile().getByRole('article')).toHaveTextContent('Клиент Ольги в Казани');
  expect(filter).toHaveAccessibleName('Фильтры и сортировка: 3');

  const actions = mobile().getByLabelText('Ещё действия CRM');
  await user.click(actions);
  await user.click(mobile().getByRole('button', { name: 'Загрузить клиентов' }));
  const importForm = within(await screen.findByRole('dialog', { name: 'Загрузить клиентов' }));
  const file = new File(['mock'], 'клиенты.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  await user.upload(importForm.getByLabelText('Файл клиентов'), file);
  await user.click(importForm.getByRole('button', { name: 'Закрыть форму' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(actions);
  await user.selectOptions(mobile().getByLabelText('Синхронизация'), 'local');
  expect(mobile().getByRole('article')).toHaveTextContent('Клиент Ольги в Казани');
  await user.click(mobile().getByRole('button', { name: 'Распределить клиентов' }));
  const distribution = within(await screen.findByRole('dialog', { name: 'Распределить клиентов' }));
  expect(distribution.getByRole('button', { name: 'Проверить очередь' })).toBeDisabled();
  await user.click(distribution.getByRole('checkbox', { name: 'Ольга' }));
  expect(distribution.getByRole('button', { name: 'Проверить очередь' })).toBeEnabled();
  await user.click(distribution.getByRole('button', { name: 'Закрыть форму' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(actions);
  await user.click(mobile().getByRole('button', { name: 'Загрузить клиентов' }));
  const reopened = within(await screen.findByRole('dialog', { name: 'Загрузить клиентов' }));
  expect((reopened.getByLabelText('Файл клиентов') as HTMLInputElement).files?.[0]).toBe(file);
  expect(reopened.getByRole('button', { name: 'Проверить файл' })).toBeEnabled();
});
