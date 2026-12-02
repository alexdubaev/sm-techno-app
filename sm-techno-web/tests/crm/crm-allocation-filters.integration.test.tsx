import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';

import { CrmAllocationWorkspace } from '@/components/crm/crm-allocation-workspace';
import { fetchPrimaryCrmClients, requestJsonWithInit } from '@/lib/api';

vi.mock('@/lib/api', { spy: true });

test('combines allocation status, manager, region and search in the admin client list', async () => {
  const user = userEvent.setup();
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
    items: items.map(({ id, name, city }) => ({
      id, name, city, documentName: name, fullName: name, version: 1,
      inn: '', kpp: '', website: '', contactPerson: '', email: '', phone: '',
      notes: '', linkedCounterpartyId: null, syncStatus: 'local', syncError: '',
      createdAt: '', updatedAt: '', assignment: null, workOwners: [],
    })),
  });

  render(<CrmAllocationWorkspace ownerId={1} renderClients={({ clients }) => (
    <ul aria-label="Результаты"><li>{clients.map((client) => client.name).join(' · ')}</li></ul>
  )} />);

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
