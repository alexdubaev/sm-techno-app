import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestBoard } from '@/components/requests/request-board';
import { server } from '../auth/server';

// App Router сообщает подписчикам и о прямых изменениях истории.
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const go = (url: string) => window.history.replaceState(null, '', url);
  return { listeners, go, replace: vi.fn(go), push: vi.fn(go) };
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
    useRouter: () => ({ push: nav.push, replace: nav.replace }),
  };
});

const auth = vi.hoisted(() => ({ role: 'manager' }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: 'company', company: { id: 'company', role: auth.role }, user: { id: 2 } }),
}));

const HOUR = 3_600_000;
const iso = (offset: number) => new Date(Date.now() + offset).toISOString();
const naive = (offset: number) => iso(offset).replace('Z', '');

function record(id: number, stage: number, extra: object) {
  return {
    id, title: `Заявка ${id}`, contact_name: `Контакт ${id}`, contact_phone: '', client_id: null, client_name: `Клиент ${id}`,
    stage_id: stage, creator_user_id: 2, creator_name: 'Менеджер', created_at: naive(-48 * HOUR), updated_at: naive(-10 * HOUR),
    archived_at: null, archive_reason: null, can_write: true, can_delete: false,
    supply_status: null, assignee_name: null, answered_at: null, answer_unread: false, unread_count: 0,
    activity_at: naive(-10 * HOUR), due_at: null, ...extra,
  };
}

// Ожидаемый порядок разобран вручную по правилу срочности из спецификации:
// №1 просрочена (этап «Уточнение»), №4 ответ готов, №2 срок < 24 ч, затем №3 и №5 по активности.
const requests = [
  record(5, 1, { activity_at: naive(-3 * HOUR) }),
  record(3, 1, { activity_at: naive(-2 * HOUR) }),
  record(2, 1, { supply_status: 'claimed', assignee_name: 'Борис', due_at: iso(3 * HOUR + 600_000), activity_at: naive(-1 * HOUR) }),
  record(4, 2, { supply_status: 'answered', answer_unread: true, answered_at: naive(-4 * HOUR) }),
  record(1, 2, { supply_status: 'pending', due_at: iso(-5 * HOUR - 600_000), activity_at: naive(-20 * HOUR) }),
];
const stages = [{ id: 1, name: 'Новые' }, { id: 2, name: 'Уточнение' }];

type Calls = { list: URLSearchParams[]; stages: number; detail: number };

function mockApi(options: { canManageStages?: boolean; filter?: (params: URLSearchParams) => object[] } = {}) {
  const calls: Calls = { list: [], stages: 0, detail: 0 };
  server.use(
    http.get('/api/requests', ({ request }) => {
      const params = new URL(request.url).searchParams;
      calls.list.push(params);
      return HttpResponse.json({
        requests: options.filter ? options.filter(params) : requests, can_create: true, can_manage_stages: Boolean(options.canManageStages),
      });
    }),
    http.get('/api/requests/stages', () => {
      calls.stages += 1;
      return HttpResponse.json({ stages });
    }),
    http.get('/api/requests/telegram/status', () => HttpResponse.json({ configured: false, enabled: false, linked: false })),
    http.get('/api/requests/:id', ({ params }) => {
      calls.detail += 1;
      const found = requests.find((item) => String(item.id) === params.id);
      return HttpResponse.json({ request: found, events: [] });
    }),
  );
  return calls;
}

function viewport(mobile: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: mobile, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
}

function titles(list: HTMLElement) {
  return within(list).getAllByRole('link').map((link) => link.textContent?.match(/№(\d+)/)?.[1]);
}

beforeEach(() => {
  auth.role = 'manager';
  viewport(true);
  vi.stubGlobal('scrollTo', vi.fn());
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const replaceState = window.history.replaceState.bind(window.history);
  vi.spyOn(window.history, 'replaceState').mockImplementation((...args) => {
    replaceState(...args);
    nav.listeners.forEach((listener) => listener());
  });
  nav.go('/requests');
});
afterEach(() => vi.unstubAllGlobals());

describe('стартовый экран заявок на телефоне', () => {
  it('сразу показывает свои заявки одним списком по срочности, без настроек на первом экране', async () => {
    const calls = mockApi({ canManageStages: true });
    render(<RequestBoard headerSettings={<p>Оповещения в Telegram</p>} />);
    const list = await screen.findByRole('list', { name: 'Заявки по срочности' });
    expect(titles(list)).toEqual(['1', '4', '2', '3', '5']);
    expect(calls.list[0].get('mine')).toBe('true');
    const first = within(list).getAllByRole('link')[0];
    expect(within(first).getByText('Просрочено на 5 ч')).toBeInTheDocument();
    expect(within(first).getByText('Ждёт снабжения')).toBeInTheDocument();
    expect(within(list).getByText('В работе · Борис')).toBeInTheDocument();
    expect(screen.queryByText('Оповещения в Telegram')).not.toBeInTheDocument();
    expect(screen.queryByText('Настроить этапы')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Следующий этап' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Новая заявка' })).toHaveClass('crm-fab');
  });

  it('прячет Telegram, этапы и «Обновить» в меню «⋯»', async () => {
    const calls = mockApi({ canManageStages: true });
    const user = userEvent.setup();
    render(<RequestBoard headerSettings={<p>Оповещения в Telegram</p>} />);
    await screen.findByRole('list', { name: 'Заявки по срочности' });
    await user.click(screen.getByRole('button', { name: 'Настройки заявок' }));
    const sheet = await screen.findByRole('dialog', { name: 'Настройки заявок' });
    expect(within(sheet).getByText('Оповещения в Telegram')).toBeInTheDocument();
    expect(within(sheet).getByText('Настроить этапы')).toBeInTheDocument();
    const before = calls.list.length;
    await user.click(within(sheet).getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(calls.list.length).toBe(before + 1));
  });

  it('держит подборку и этап в шторке «Фильтры», пишет их в URL и считает активные', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<RequestBoard />);
    await screen.findByRole('list', { name: 'Заявки по срочности' });
    await user.click(screen.getByRole('button', { name: 'Фильтры' }));
    const sheet = await screen.findByRole('dialog', { name: 'Фильтры' });
    const presets = within(sheet).getByRole('group', { name: 'Подборки' });
    for (const label of ['Активные', 'Ответы снабжения', 'Ждёт снабжения', 'Не переданы', 'Просрочено', 'Архив']) {
      expect(within(presets).getByRole('button', { name: new RegExp(`^${label}`) })).toBeInTheDocument();
    }
    await user.click(within(presets).getByRole('button', { name: /^Ждёт снабжения/ }));
    await user.click(within(within(sheet).getByRole('group', { name: 'Этап' })).getByRole('button', { name: /^Уточнение/ }));
    await user.click(within(sheet).getByRole('button', { name: 'Показать 1 заявка' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Фильтры' })).not.toBeInTheDocument());
    const params = new URLSearchParams(window.location.search);
    expect(params.get('preset')).toBe('waiting');
    expect(params.get('stage')).toBe('2');
    expect(titles(screen.getByRole('list', { name: 'Заявки по срочности' }))).toEqual(['1']);
    expect(screen.getByRole('button', { name: 'Фильтры: 2' })).toBeInTheDocument();
  });

  it('ищет при вводе по всем этапам, не стирая список, и предлагает сбросить пустой поиск', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const calls = mockApi({ filter: (params) => params.get('q') ? [] : requests });
    server.use(http.get('/api/requests', async ({ request }) => {
      const params = new URL(request.url).searchParams;
      calls.list.push(params);
      if (params.get('q')) await gate;
      return HttpResponse.json({ requests: params.get('q') ? [] : requests, can_create: true, can_manage_stages: false });
    }));
    const user = userEvent.setup();
    render(<RequestBoard />);
    await screen.findByRole('list', { name: 'Заявки по срочности' });
    await user.type(screen.getByRole('searchbox', { name: 'Поиск заявок' }), 'Заявка 2');
    await waitFor(() => expect(calls.list.at(-1)?.get('q')).toBe('Заявка 2'));
    expect(new URLSearchParams(window.location.search).get('q')).toBe('Заявка 2');
    expect(screen.queryByText('Загрузка заявок…')).not.toBeInTheDocument();
    expect(titles(screen.getByRole('list', { name: 'Заявки по срочности' }))).toEqual(['2']);
    await act(async () => release());
    await user.click(await screen.findByRole('button', { name: 'Сбросить поиск' }));
    expect(new URLSearchParams(window.location.search).has('q')).toBe(false);
    expect(screen.getByRole('searchbox', { name: 'Поиск заявок' })).toHaveValue('');
  });

  it('у admin по умолчанию «Все», выбор «Мои / Все» запоминается на устройстве', async () => {
    auth.role = 'admin';
    const calls = mockApi();
    const user = userEvent.setup();
    const first = render(<RequestBoard />);
    await screen.findByRole('list', { name: 'Заявки по срочности' });
    expect(calls.list[0].has('mine')).toBe(false);
    expect(screen.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Мои' }));
    await waitFor(() => expect(calls.list.at(-1)?.get('mine')).toBe('true'));
    first.unmount();
    nav.go('/requests');
    render(<RequestBoard />);
    expect(await screen.findByRole('button', { name: 'Мои' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('«Доска» на телефоне — вкладки этапов с числами, без стрелок', async () => {
    mockApi();
    nav.go('/requests?layout=board');
    const user = userEvent.setup();
    render(<RequestBoard />);
    const tabs = await screen.findByRole('navigation', { name: 'Этапы заявок' });
    expect(within(tabs).getByRole('button', { name: /Новые\s*3/ })).toHaveAttribute('aria-pressed', 'true');
    expect(titles(screen.getByRole('list', { name: 'Заявки этапа «Новые»' }))).toEqual(['2', '3', '5']);
    await user.click(within(tabs).getByRole('button', { name: /Уточнение\s*2/ }));
    expect(new URLSearchParams(window.location.search).get('stage')).toBe('2');
    expect(titles(screen.getByRole('list', { name: 'Заявки этапа «Уточнение»' }))).toEqual(['1', '4']);
    expect(screen.queryByRole('button', { name: /этап$/ })).not.toBeInTheDocument();
  });
});

describe('доска на десктопе', () => {
  it('показывает статус снабжения и срок на карточках, колонки по срочности с числом просроченных', async () => {
    viewport(false);
    mockApi();
    render(<RequestBoard />);
    const board = await screen.findByRole('region', { name: 'Доска заявок' });
    const second = await within(board).findByRole('region', { name: 'Уточнение' });
    expect(within(second).getByLabelText('Заявок: 2')).toBeInTheDocument();
    expect(within(second).getByLabelText('Просрочено: 1')).toBeInTheDocument();
    expect(titles(second)).toEqual(['1', '4']);
    expect(within(second).getByText('Ответ готов')).toBeInTheDocument();
    const first = within(board).getByRole('region', { name: 'Новые' });
    expect(within(first).queryByLabelText(/Просрочено/)).not.toBeInTheDocument();
    expect(within(first).getByText('В работе · Борис')).toBeInTheDocument();
    expect(within(first).getByText('Осталось 3 ч')).toBeInTheDocument();
    expect(within(first).getAllByText('Не передана')).toHaveLength(2);
    const toolbar = screen.getByRole('heading', { name: 'Заявки', level: 1 }).closest('header')!;
    for (const name of ['Мои', 'Все', 'Список', 'Доска', 'Новая заявка', 'Настройки заявок']) {
      expect(within(toolbar).getByRole('button', { name: new RegExp(name) })).toBeInTheDocument();
    }
    expect(within(toolbar).getByRole('searchbox', { name: 'Поиск заявок' })).toBeInTheDocument();
    expect(within(toolbar).getByRole('group', { name: 'Подборки' })).toBeInTheDocument();
  });

  it('отметка прочтения обновляет только список, без этапов и карточки', async () => {
    viewport(false);
    const calls = mockApi();
    nav.go('/requests?request=2');
    const user = userEvent.setup();
    render(<RequestBoard renderChat={({ reload }) => <button type="button" onClick={reload}>Прочитано</button>} />);
    await screen.findByRole('region', { name: 'Карточка заявки' });
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(0));
    const before = { list: calls.list.length, stages: calls.stages, detail: calls.detail };
    await user.click(screen.getByRole('button', { name: 'Прочитано' }));
    await waitFor(() => expect(calls.list.length).toBe(before.list + 1));
    expect(calls.stages).toBe(before.stages);
    expect(calls.detail).toBe(before.detail);
  });
});

describe('возврат в карточку клиента', () => {
  function mockClient() {
    let created: object | undefined;
    mockApi();
    server.use(
      http.get('/api/requests/clients', () => HttpResponse.json({
        clients: [{ id: 12, name: 'Клиент из CRM', phone: '555-0123', contact_person: null }],
      })),
      http.get('/api/crm/clients/12/contacts', () => HttpResponse.json({ items: [] })),
      http.post('/api/requests', async ({ request }) => {
        created = await request.json() as object;
        return HttpResponse.json({ request: requests[0] });
      }),
    );
    return () => created;
  }

  it.each([true, false])('после создания и по «Отмена» ведёт в /crm?client=ID (мобильный=%s)', async (mobile) => {
    viewport(mobile);
    const created = mockClient();
    nav.go('/requests?client=12&new=1&from=client');
    const user = userEvent.setup();
    const view = render(<RequestBoard />);
    await user.click(await screen.findByRole('button', { name: 'Отмена' }));
    expect(nav.replace).toHaveBeenLastCalledWith('/crm?client=12&section=requests&companyId=company');
    view.unmount();

    nav.go('/requests?client=12&new=1&from=client');
    render(<RequestBoard />);
    const submit = await screen.findByRole('button', { name: 'Создать заявку' });
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    await waitFor(() => expect(created()).toMatchObject({ client_id: 12 }));
    await waitFor(() => expect(nav.replace).toHaveBeenLastCalledWith('/crm?client=12&section=requests&companyId=company'));
  });

  it('прежние ?new=1&from=crm и ?client=ID работают как раньше', async () => {
    mockClient();
    nav.go('/requests?new=1&from=crm');
    const user = userEvent.setup();
    const view = render(<RequestBoard />);
    await user.click(await screen.findByRole('button', { name: 'Отмена' }));
    expect(nav.replace).toHaveBeenLastCalledWith('/crm?companyId=company');
    view.unmount();

    nav.go('/requests?client=12&preset=overdue');
    render(<RequestBoard />);
    await user.click(await screen.findByRole('button', { name: 'Отмена' }));
    expect(nav.replace).toHaveBeenLastCalledWith('/requests?preset=overdue&companyId=company');
  });
});
