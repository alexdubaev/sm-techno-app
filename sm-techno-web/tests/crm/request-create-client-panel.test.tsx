import { render, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClientRequestsPanel } from '@/components/crm/client-requests-panel';
import { NewClientRequestLink } from '@/components/requests/new-client-request-link';
import { server } from '../auth/server';

vi.mock('@/lib/company-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/company-context')>()),
  getActiveCompanyId: () => 'company',
}));

const HOUR = 3_600_000;
const naive = (offset: number) => new Date(Date.now() + offset).toISOString().replace('Z', '');

function record(id: number, extra: object) {
  return {
    id, title: `Насос ${id}`, contact_name: 'Контакт', contact_phone: '', client_id: 12, client_name: 'Клиент',
    stage_id: 1, creator_user_id: 2, creator_name: 'Менеджер', created_at: naive(-48 * HOUR), updated_at: naive(-10 * HOUR),
    archived_at: null, archive_reason: null, can_write: true, can_delete: false,
    supply_status: null, assignee_name: null, answered_at: null, answer_unread: false, unread_count: 0,
    activity_at: naive(-10 * HOUR), due_at: null, ...extra,
  };
}

function mockList(requests: object[], canCreate = true) {
  const calls: URLSearchParams[] = [];
  server.use(http.get('/api/requests', ({ request }) => {
    calls.push(new URL(request.url).searchParams);
    return HttpResponse.json({ requests, can_create: canCreate, can_manage_stages: false });
  }));
  return calls;
}

beforeEach(() => vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible'));
afterEach(() => vi.unstubAllGlobals());

describe('ссылка «Новая заявка» из карточки клиента', () => {
  it('ведёт на создание с клиентом и возвратом в карточку', () => {
    render(<NewClientRequestLink clientId={12} className="x" />);
    expect(screen.getByRole('link', { name: 'Новая заявка' }))
      .toHaveAttribute('href', '/requests?client=12&new=1&from=client&companyId=company');
  });
});

describe('блок «Заявки» в карточке клиента', () => {
  it('показывает заявки клиента со статусом снабжения и сроком, ссылка возвращает в ту же карточку', async () => {
    const calls = mockList([
      record(1, { supply_status: 'pending', due_at: new Date(Date.now() - 5 * HOUR - 600_000).toISOString() }),
      record(2, { supply_status: 'answered', answer_unread: true, answered_at: naive(-2 * HOUR) }),
      record(3, {}),
    ]);
    render(<ClientRequestsPanel clientId={12} canCreate />);
    const region = await screen.findByRole('region', { name: /Заявки/ });
    const items = await within(region).findAllByRole('link', { name: /Насос/ });
    expect(calls[0].get('client_id')).toBe('12');
    expect(items).toHaveLength(3);
    const overdue = items.find((link) => link.textContent?.includes('№1'))!;
    expect(overdue).toHaveAttribute('href', '/requests?request=1&from=client&client=12&companyId=company');
    expect(within(overdue).getByText('Ждёт снабжения')).toBeInTheDocument();
    expect(within(overdue).getByText('Просрочено на 5 ч')).toBeInTheDocument();
    expect(within(items.find((link) => link.textContent?.includes('№2'))!).getByText('Ответ готов')).toBeInTheDocument();
    expect(within(items.find((link) => link.textContent?.includes('№3'))!).getByText('Не передана')).toBeInTheDocument();
    expect(within(region).getByRole('link', { name: 'Новая заявка' })).toBeInTheDocument();
  });

  it('пустое состояние предлагает «Новая заявка»', async () => {
    mockList([]);
    render(<ClientRequestsPanel clientId={12} canCreate />);
    expect(await screen.findByText('У клиента пока нет заявок.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Новая заявка' }))
      .toHaveAttribute('href', '/requests?client=12&new=1&from=client&companyId=company');
  });

  it('наблюдателю не предлагает создание', async () => {
    mockList([record(1, {})]);
    render(<ClientRequestsPanel clientId={12} canCreate={false} />);
    await screen.findByRole('link', { name: /Насос 1/ });
    expect(screen.queryByRole('link', { name: 'Новая заявка' })).not.toBeInTheDocument();
  });
});
