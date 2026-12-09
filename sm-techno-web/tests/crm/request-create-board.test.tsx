import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestBoard } from '@/components/requests/request-board';
import { server } from '../auth/server';

const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const go = (url: string) => {
    window.history.replaceState(null, '', url);
    listeners.forEach((listener) => listener());
  };
  return { listeners, go, replace: vi.fn(go) };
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
    useRouter: () => ({ push: nav.replace, replace: nav.replace }),
  };
});

const auth = vi.hoisted(() => ({ legacy: false }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: 'company', company: { id: 'company', role: 'manager', isLegacy: auth.legacy }, user: { id: 2 } }),
}));

const record = {
  id: 77, title: '', contact_name: 'Клиент из CRM', contact_phone: '', client_id: 12, client_name: 'Клиент из CRM',
  stage_id: 1, creator_user_id: 2, creator_name: 'Менеджер', created_at: '2026-12-01T09:00:00', updated_at: '2026-12-01T09:00:00',
  archived_at: null, archive_reason: null, can_write: true, can_delete: false, supply_status: null, unread_count: 0,
};

function mockApi() {
  server.use(
    http.get('/api/requests', () => HttpResponse.json({ requests: [{ ...record, id: 5, title: 'Старая заявка' }], can_create: true, can_manage_stages: false })),
    http.get('/api/requests/stages', () => HttpResponse.json({ stages: [{ id: 1, name: 'Новые' }] })),
    http.get('/api/requests/telegram/status', () => HttpResponse.json({ configured: false, enabled: false, linked: false })),
    http.get('/api/requests/clients', () => HttpResponse.json({ clients: [{ id: 12, name: 'Клиент из CRM', phone: '555-0123', contact_person: null }] })),
    http.get('/api/crm/clients/12/contacts', () => HttpResponse.json({ items: [] })),
    http.post('/api/requests', () => HttpResponse.json({ request: record })),
  );
}

beforeEach(() => {
  auth.legacy = false;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  mockApi();
});
afterEach(() => vi.unstubAllGlobals());

async function openFromClient(button: string) {
  nav.go('/requests?client=12&new=1&from=client');
  const user = userEvent.setup();
  render(<RequestBoard />);
  const submit = await screen.findByRole('button', { name: button });
  await waitFor(() => expect(submit).toBeEnabled());
  return { user, submit };
}

describe('создание из карточки клиента на доске заявок', () => {
  it('после активации фоновой вкладки загружает доску и подставляет клиента', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    let stageLoads = 0;
    server.use(http.get('/api/requests/stages', () => {
      stageLoads += 1;
      return HttpResponse.json({ stages: [{ id: 1, name: 'Новые' }] });
    }));
    nav.go('/requests?client=12&new=1&from=client');
    render(<RequestBoard />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(stageLoads).toBe(0);

    act(() => {
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
    });

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Клиент из CRM')).toBeInTheDocument();
    await waitFor(() => expect(stageLoads).toBe(1));
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(stageLoads).toBe(1);
  });

  it('шторка открывается поверх списка: клиент и телефон подставлены, список остаётся', async () => {
    await openFromClient('Создать заявку');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Клиент из CRM')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Телефон')).toHaveValue('555-0123');
    // Под шторкой список остаётся на месте (для скринридера он скрыт за модальным окном).
    expect(await screen.findByRole('link', { name: /Старая заявка/, hidden: true })).toBeInTheDocument();
  });

  it('«Создать и передать в снабжение» ведёт в заявку с handoff=1 и сохраняет возврат в карточку клиента', async () => {
    const { user, submit } = await openFromClient('Создать и передать в снабжение');
    await user.click(submit);
    await waitFor(() => expect(nav.replace).toHaveBeenLastCalledWith(
      expect.stringMatching(/^\/requests\?request=77&handoff=1&.*from=client&client=12/),
    ));
  });

  it.each([
    [false, '/crm?client=12&section=requests&companyId=company'],
    [true, '/crm?documents=12&section=requests&companyId=company'],
  ])('возврат в карточку: СМ ТЕХНО=%s → %s', async (legacy, target) => {
    auth.legacy = legacy;
    const { user, submit } = await openFromClient('Создать заявку');
    await user.click(submit);
    await waitFor(() => expect(nav.replace).toHaveBeenLastCalledWith(target));
    nav.go('/requests?client=12&new=1&from=client');
    await user.click(await screen.findByRole('button', { name: 'Отмена' }));
    expect(nav.replace).toHaveBeenLastCalledWith(target);
  });
});
