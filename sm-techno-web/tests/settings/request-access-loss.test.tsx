import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { RequestBoard } from '@/components/requests/request-board';
import { SupplyWorkspace } from '@/components/supply/supply-workspace';
import { server } from '../auth/server';

// App Router сообщает подписчикам и о прямых изменениях истории.
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const go = (url: string) => window.history.replaceState(null, '', url);
  return { listeners, go };
});
vi.mock('next/navigation', async () => {
  const { useMemo, useSyncExternalStore } = await import('react');
  const subscribe = (callback: () => void) => {
    nav.listeners.add(callback);
    return () => { nav.listeners.delete(callback); };
  };
  return {
    usePathname: () => useSyncExternalStore(subscribe, () => window.location.pathname),
    useSearchParams: () => {
      const search = useSyncExternalStore(subscribe, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
    useRouter: () => ({ push: nav.go, replace: nav.go }),
  };
});

const auth = vi.hoisted(() => ({ role: 'manager' }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: 'company', company: { id: 'company', role: auth.role }, user: { id: 2 } }),
}));
vi.mock('@/components/settings/telegram/request-telegram-settings', () => ({ RequestTelegramSettings: () => null }));
vi.mock('@/components/requests/request-deal', () => ({ RequestDeal: () => null }));

const date = '2026-12-03T08:15:00';
const request = {
  id: 10, title: 'Проверяемая заявка', contact_name: 'Проверяемый контакт', contact_phone: '',
  client_id: null, client_name: null, stage_id: 1, creator_user_id: 2, creator_name: 'Менеджер',
  created_at: date, updated_at: date, archived_at: null, archive_reason: null, can_write: true, can_delete: false,
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  class ViewportObserver {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('IntersectionObserver', ViewportObserver);
  vi.stubGlobal('ResizeObserver', ViewportObserver);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const replaceState = window.history.replaceState.bind(window.history);
  vi.spyOn(window.history, 'replaceState').mockImplementation((...args) => {
    replaceState(...args);
    nav.listeners.forEach((listener) => listener());
  });
});
afterEach(() => vi.unstubAllGlobals());

it('keeps an open request when filtering, then removes the selected card and chat after a confirmed denial', async () => {
  auth.role = 'manager';
  window.history.replaceState(null, '', '?request=10');
  let filtered = false;
  let denied = false;
  server.use(
    http.get('/api/requests', ({ request: incoming }) => {
      filtered = new URL(incoming.url).searchParams.get('q') === 'другая заявка';
      return HttpResponse.json({ requests: filtered ? [] : [request], can_create: true, can_manage_stages: false });
    }),
    http.get('/api/requests/stages', () => HttpResponse.json({ stages: [{ id: 1, name: 'Новые' }] })),
    http.get('/api/requests/10', () => denied
      ? HttpResponse.json({ detail: 'Доступ к заявке прекращён.' }, { status: 403 })
      : HttpResponse.json({ request, events: [{ id: 1, kind: 'created', body: 'История выбранной заявки', actor_name: 'Менеджер', created_at: date }] })),
  );
  const user = userEvent.setup();
  render(<RequestBoard renderChat={() => <p>Чат выбранной заявки</p>} />);
  const detail = await screen.findByRole('region', { name: 'Карточка заявки' });
  expect(within(detail).getByText(request.contact_name)).toBeInTheDocument();
  const cardTime = detail.querySelector('time')?.textContent;
  expect(cardTime).toBeTruthy();
  expect(screen.getAllByText(cardTime!).filter((element) => element.tagName === 'TIME')).toHaveLength(2);
  await user.type(screen.getByRole('searchbox', { name: 'Поиск заявок' }), 'другая заявка{Enter}');
  await waitFor(() => expect(filtered).toBe(true));
  expect(detail).toBeInTheDocument();
  expect(screen.getByText('Чат выбранной заявки')).toBeInTheDocument();

  denied = true;
  await user.click(screen.getByRole('button', { name: 'Настройки заявок' }));
  await user.click(await screen.findByRole('button', { name: 'Обновить' }));
  expect(await screen.findByText('Доступ к заявке прекращён.')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Карточка заявки' })).not.toBeInTheDocument();
  expect(screen.queryByText('Чат выбранной заявки')).not.toBeInTheDocument();
  expect(screen.queryByText(/История выбранной заявки/)).not.toBeInTheDocument();
});

it('removes the supply card and its thread when the request is deleted', async () => {
  auth.role = 'supplier';
  window.history.replaceState(null, '', '?request=10');
  let deleted = false;
  server.use(
    http.get('/api/supply', () => HttpResponse.json({
      requests: deleted ? [] : [{ ...request, due_at: null, assignee_name: null, supply_status: 'pending', unread_count: 0 }],
    })),
    http.get('/api/supply/10/messages', () => deleted
      ? HttpResponse.json({ detail: 'Заявка не найдена.' }, { status: 404 })
      : HttpResponse.json({
        messages: [{ id: 1, kind: 'message', body: 'Переписка удалённой заявки', actor_user_id: 2, actor_name: 'Менеджер', created_at: date, files: [] }],
        before: null, supply: { sent_at: date, due_at: null, assignee_name: null, claimed_at: null, answered_at: null },
        can_handoff: false, can_chat: false, can_claim: true, can_answer: false, can_read_mark: false, personal_message_count: null,
      })),
  );
  const user = userEvent.setup();
  render(<SupplyWorkspace requestId={10} />);
  const detail = await screen.findByRole('region', { name: 'Карточка заявки' });
  await within(detail).findByText(request.contact_name);
  await screen.findByText('Переписка удалённой заявки');
  const refresh = await screen.findByRole('button', { name: 'Обновить' });

  deleted = true;
  await user.click(refresh);
  expect(await screen.findByText('Заявка недоступна.')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: request.title })).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Карточка заявки' })).not.toBeInTheDocument();
  expect(screen.queryByText('Переписка удалённой заявки')).not.toBeInTheDocument();
});

it.each([false, true])('preserves the distinction between an untouched and a cleared phone (cleared=%s)', async (cleared) => {
  auth.role = 'manager';
  window.history.replaceState(null, '', '?client=12');
  let payload: object | undefined;
  server.use(
    http.get('/api/requests', () => HttpResponse.json({ requests: [], can_create: true, can_manage_stages: false })),
    http.get('/api/requests/stages', () => HttpResponse.json({ stages: [{ id: 1, name: 'Новые' }] })),
    http.get('/api/requests/clients', () => HttpResponse.json({
      clients: [{ id: 12, name: 'Клиент из CRM', phone: '555-0123', contact_person: null }],
    })),
    http.get('/api/crm/clients/12/contacts', () => HttpResponse.json({ items: [] })),
    http.post('/api/requests', async ({ request: incoming }) => {
      payload = await incoming.json() as object;
      return HttpResponse.json({ request });
    }),
  );
  const user = userEvent.setup();
  render(<RequestBoard />);
  const phone = await screen.findByLabelText('Телефон');
  expect(phone).toHaveValue('555-0123');
  if (cleared) await user.clear(phone);
  const create = screen.getByRole('button', { name: 'Создать заявку' });
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
  await waitFor(() => expect(payload).toMatchObject({ client_id: 12 }));
  if (cleared) expect(payload).toHaveProperty('contact_phone', '');
  else expect(payload).not.toHaveProperty('contact_phone');
});
