import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';

import { CrmAllocationWorkspace } from '@/components/crm/crm-allocation-workspace';
import { fetchPrimaryCrmClients, requestJsonWithInit } from '@/lib/api';

vi.mock('@/lib/api', { spy: true });

function renderWorkspace(isMobile = false) {
  const items = [
    { id: 1, name: 'Свободный клиент', city: 'Казань', region: 'Татарстан', managerId: null, released: 0 },
    { id: 2, name: 'Клиент Ольги в Казани', city: 'Казань', region: ' татарстан ', managerId: 20, released: 0 },
    { id: 3, name: 'Клиент Ивана в Казани', city: 'Казань', region: 'Татарстан', managerId: 21, released: 0 },
    { id: 4, name: 'Клиент Ольги в Омске', city: 'Омск', region: 'Омская область', managerId: 20, released: 0 },
  ];
  vi.mocked(requestJsonWithInit).mockResolvedValue({
    items,
    locations: ['Казань', 'Татарстан', 'татарстан', 'Омск', 'Омская область'],
    managers: [{ id: 20, name: 'Ольга' }, { id: 21, name: 'Иван' }],
  });
  vi.mocked(fetchPrimaryCrmClients).mockResolvedValue({
    ownerId: 1,
    orderVersion: 0,
    items: items.map(({ id, name, city, region }) => ({
      id, name, city, region, documentName: name, fullName: name, version: 1,
      inn: '', kpp: '', website: '', contactPerson: '', email: '', phone: '',
      notes: '', linkedCounterpartyId: null, syncStatus: 'local', syncError: '',
      createdAt: '', updatedAt: '', assignment: null, workOwners: [],
    })),
  });

  render(<CrmAllocationWorkspace ownerId={1} isMobile={isMobile} renderClients={({ clients }) => (
    <ul aria-label="Результаты"><li>{clients.map((client) => client.name).join(' · ')}</li></ul>
  )} />);
}

test('combines allocation status, manager, region and search in the admin client list', async () => {
  const user = userEvent.setup();
  renderWorkspace();

  const status = screen.getByLabelText('Закрепление');
  const manager = screen.getByLabelText('Менеджер', { exact: true });
  const location = screen.getByLabelText('Город или регион', { exact: true });
  const results = () => screen.getByRole('list', { name: 'Результаты' });

  expect(await screen.findByText('Свободный клиент', { exact: true })).toBeVisible();
  expect(status).toHaveValue('free');
  await user.selectOptions(manager, '20');
  expect(status).toHaveValue('assigned');
  expect(results()).toHaveTextContent('Клиент Ольги в Казани · Клиент Ольги в Омске');

  await user.selectOptions(location, 'татарстан');
  expect(results()).toHaveTextContent(/^Клиент Ольги в Казани$/);
  await user.type(screen.getByRole('searchbox', { name: 'Поиск по базе' }), 'Иван');
  expect(screen.getByText('По выбранным фильтрам клиентов нет.')).toBeVisible();
  await user.clear(screen.getByRole('searchbox', { name: 'Поиск по базе' }));
  await user.selectOptions(status, 'free');
  expect(manager).toHaveValue('');
  expect(results()).toHaveTextContent(/^Свободный клиент$/);
  await user.selectOptions(status, 'all');
  expect(results()).toHaveTextContent('Клиент Ивана в Казани');
  expect(results()).not.toHaveTextContent('Клиент Ольги в Омске');
  await user.selectOptions(location, 'омск');
  expect(results()).toHaveTextContent(/^Клиент Ольги в Омске$/);

  await user.click(screen.getByRole('button', { name: 'Сбросить фильтры' }));
  expect(status).toHaveValue('free');
  expect(location).toHaveValue('');
  expect(results()).toHaveTextContent(/^Свободный клиент$/);
});

test('SIRNICE uses the common mobile sheet while retaining its allocation and upload actions', async () => {
  const user = userEvent.setup();
  renderWorkspace(true);
  const results = await screen.findByRole('list', { name: 'Результаты' });
  const filter = screen.getByRole('button', { name: 'Фильтры и сортировка' });
  await user.click(filter);
  const sheet = within(await screen.findByRole('dialog', { name: 'Фильтры и сортировка' }));
  await user.selectOptions(sheet.getByLabelText('Менеджер'), '20');
  await user.selectOptions(sheet.getByLabelText('Город или регион'), 'татарстан');
  expect(results).toHaveTextContent(/^Свободный клиент$/);
  await user.click(sheet.getByRole('button', { name: 'Показать 1 клиента' }));
  expect(results).toHaveTextContent(/^Клиент Ольги в Казани$/);
  expect(filter).toHaveAccessibleName('Фильтры и сортировка: 3');

  const actions = screen.getByLabelText('Ещё действия CRM');
  await user.click(actions);
  await user.click(screen.getByRole('button', { name: 'Загрузить клиентов' }));
  const importForm = within(await screen.findByRole('dialog', { name: 'Загрузить клиентов' }));
  const file = new File(['mock'], 'клиенты.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  await user.upload(importForm.getByLabelText('Файл клиентов'), file);
  await user.click(importForm.getByRole('button', { name: 'Закрыть форму' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(actions);
  await user.click(screen.getByRole('button', { name: 'Распределить клиентов' }));
  const distribution = within(await screen.findByRole('dialog', { name: 'Распределить клиентов' }));
  expect(distribution.getByRole('button', { name: 'Проверить очередь' })).toBeDisabled();
  await user.click(distribution.getByRole('checkbox', { name: 'Ольга' }));
  expect(distribution.getByRole('button', { name: 'Проверить очередь' })).toBeEnabled();
  await user.click(distribution.getByRole('button', { name: 'Закрыть форму' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(actions);
  await user.click(screen.getByRole('button', { name: 'Загрузить клиентов' }));
  const reopened = within(await screen.findByRole('dialog', { name: 'Загрузить клиентов' }));
  expect((reopened.getByLabelText('Файл клиентов') as HTMLInputElement).files?.[0]).toBe(file);
  expect(reopened.getByRole('button', { name: 'Проверить файл' })).toBeEnabled();
});
