import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { SupplyWorkspace } from '@/components/supply/supply-workspace';
import { server } from '../auth/server';

vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (listener: () => void) => {
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  };
  return {
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search)),
  };
});

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: 'company', company: { id: 'company', role: 'supplier' }, user: { id: 2 } }),
}));
vi.mock('@/components/settings/telegram/request-telegram-settings', () => ({ RequestTelegramSettings: () => null }));
vi.mock('@/components/requests/request-deal', () => ({ RequestDeal: () => null }));
vi.mock('@/components/supply/request-chat', () => ({ RequestChat: () => <p>Переписка заявки</p> }));

const hour = 3_600_000;
const iso = (offset: number) => new Date(Date.now() + offset).toISOString().replace('Z', '');

function card(id: number, patch: Record<string, unknown>) {
  return {
    id, title: `Заявка ${id}`, contact_name: `Контакт ${id}`, contact_phone: '', client_name: null,
    creator_name: 'Менеджер Анна', due_at: null, assignee_name: null, assignee_user_id: null,
    supply_status: 'pending', unread_count: 0, stage_name: 'Расчёт', activity_at: iso(-hour), sent_at: iso(-3 * hour),
    answered_at: null, ...patch,
  };
}

const queue = [
  card(1, { title: 'Насос обычный', due_at: iso(30 * hour) }),
  card(2, { title: 'Клапан просроченный', due_at: iso(-5 * hour), client_name: 'ООО Ромашка' }),
  card(3, { title: 'Мотор мой', supply_status: 'claimed', assignee_name: 'Я', assignee_user_id: 2 }),
  card(4, { title: 'Фильтр чужой', supply_status: 'claimed', assignee_name: 'Иван Петров', assignee_user_id: 3 }),
  card(5, {
    title: 'Задвижка готова', supply_status: 'answered', assignee_name: 'Иван Петров', assignee_user_id: 3,
    due_at: iso(-2 * hour), answered_at: iso(-hour),
  }),
  card(6, {
    title: 'Вентиль старый ответ', supply_status: 'answered', assignee_name: 'Иван Петров', assignee_user_id: 3,
    due_at: iso(-50 * hour), answered_at: iso(-20 * hour),
  }),
];

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const replace = window.history.replaceState.bind(window.history);
  // Next.js обновляет useSearchParams после вызова публичного History API.
  vi.spyOn(window.history, 'replaceState').mockImplementation((state, unused, url) => {
    replace(state, unused, url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
});
afterEach(() => vi.unstubAllGlobals());

function serveQueue(items = queue) {
  server.use(http.get('/api/supply', () => HttpResponse.json({ requests: items })));
}

it('shows tabs with counts by status and assignee, free tab first', async () => {
  serveQueue();
  render(<SupplyWorkspace />);
  expect(await screen.findByRole('tab', { name: 'Свободные · 2' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tab', { name: 'Мои · 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Все в работе · 2' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Отвечено' })).toBeInTheDocument();
});

it('puts the overdue request first in the free tab and marks it', async () => {
  serveQueue();
  render(<SupplyWorkspace />);
  const rows = await screen.findAllByRole('listitem');
  expect(within(rows[0]).getByText(/Клапан просроченный/)).toBeInTheDocument();
  expect(within(rows[0]).getByText(/Просрочено на 5 ч/)).toBeInTheDocument();
  expect(within(rows[1]).getByText(/Насос обычный/)).toBeInTheDocument();
  expect(within(rows[0]).getByText(/ждёт 3 ч/)).toBeInTheDocument();
});

it('lists answered requests newest first without a due badge', async () => {
  serveQueue();
  const user = userEvent.setup();
  render(<SupplyWorkspace />);
  await user.click(await screen.findByRole('tab', { name: 'Отвечено' }));
  const rows = screen.getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).getByText(/Задвижка готова/)).toBeInTheDocument();
  expect(within(rows[1]).getByText(/Вентиль старый ответ/)).toBeInTheDocument();
  expect(screen.queryByText(/Просрочено/)).not.toBeInTheDocument();
});

it('filters the queue by client and by number as you type', async () => {
  serveQueue();
  const user = userEvent.setup();
  render(<SupplyWorkspace />);
  const search = await screen.findByRole('searchbox', { name: 'Поиск по очереди' });
  await user.type(search, 'ромашка');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  await user.clear(search);
  await user.type(search, '№1');
  const rows = screen.getAllByRole('listitem');
  expect(rows).toHaveLength(1);
  expect(within(rows[0]).getByText(/Насос обычный/)).toBeInTheDocument();
});

it('finds a request by its company number, keeping the internal link ID', async () => {
  serveQueue([card(42, { request_number: 'SRN-0012', title: 'Насос' }), card(12, { title: 'Другая заявка' })]);
  const user = userEvent.setup();
  render(<SupplyWorkspace />);
  await user.type(await screen.findByRole('searchbox', { name: 'Поиск по очереди' }), '№srn-0012');
  const row = screen.getByRole('link', { name: /SRN-0012 · Насос/ });
  expect(row.getAttribute('href')).toContain('request=42');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

it('claims from the row without opening the request', async () => {
  let claimed = false;
  server.use(
    http.get('/api/supply', () => HttpResponse.json({
      requests: queue.map((item) => item.id === 1 && claimed
        ? { ...item, supply_status: 'claimed', assignee_name: 'Я', assignee_user_id: 2 } : item),
    })),
    http.post('/api/supply/1/claim', () => {
      claimed = true;
      return HttpResponse.json({ ok: true });
    }),
  );
  const user = userEvent.setup();
  render(<SupplyWorkspace />);
  const row = (await screen.findByText(/Насос обычный/)).closest('li')!;
  await user.click(within(row).getByRole('button', { name: /Взять/ }));
  await waitFor(() => expect(claimed).toBe(true));
  expect(await screen.findByRole('tab', { name: 'Мои · 2' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Свободные · 1' })).toBeInTheDocument();
  expect(window.location.search).not.toContain('request=');
});

it('explains who took the request when claiming returns 409 and refreshes the list', async () => {
  let taken = false;
  server.use(
    http.get('/api/supply', () => HttpResponse.json({
      requests: queue.map((item) => item.id === 1 && taken
        ? { ...item, supply_status: 'claimed', assignee_name: 'Пётр Сидоров', assignee_user_id: 9 } : item),
    })),
    http.post('/api/supply/1/claim', () => {
      taken = true;
      return HttpResponse.json({ detail: 'Заявку уже взяли в работу.' }, { status: 409 });
    }),
  );
  const user = userEvent.setup();
  render(<SupplyWorkspace />);
  const row = (await screen.findByText(/Насос обычный/)).closest('li')!;
  await user.click(within(row).getByRole('button', { name: /Взять/ }));
  expect(await screen.findByText('Заявку уже взял Пётр Сидоров')).toBeInTheDocument();
  expect(await screen.findByRole('tab', { name: 'Свободные · 1' })).toBeInTheDocument();
});

it('shows contact phone link, stage, due and manager in the open request header', async () => {
  window.history.replaceState(null, '', '?request=2');
  serveQueue([card(2, {
    title: 'Клапан просроченный', client_name: 'ООО Ромашка', contact_name: 'Пётр', contact_phone: '+7 (495) 123-45-67',
    due_at: iso(-5 * hour), stage_name: 'Расчёт',
  })]);
  render(<SupplyWorkspace requestId={2} />);
  const detail = await screen.findByRole('region', { name: 'Карточка заявки' });
  const phone = await within(detail).findByRole('link', { name: /\+7 \(495\) 123-45-67/ });
  expect(phone).toHaveAttribute('href', 'tel:+74951234567');
  expect(within(detail).getByText('Расчёт')).toBeInTheDocument();
  expect(within(detail).getByText('Менеджер Анна')).toBeInTheDocument();
  expect(within(detail).getByText(/Просрочено на 5 ч/)).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Свободные · 1' })).toBeInTheDocument();
});

it('keeps the selected queue and the back link aligned with URL and browser history', async () => {
  window.history.replaceState(null, '', '/supply?request=2&queue=free');
  window.history.pushState(null, '', '/supply?request=2&queue=mine');
  serveQueue();
  render(<SupplyWorkspace requestId={2} />);
  expect(await screen.findByRole('tab', { name: 'Мои · 1' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getAllByRole('link', { name: 'К списку' })[0]).toHaveAttribute('href', expect.stringContaining('queue=mine'));

  act(() => window.history.back());
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Свободные · 2' })).toHaveAttribute('aria-selected', 'true'));
  expect(screen.getAllByRole('link', { name: 'К списку' })[0]).toHaveAttribute('href', expect.stringContaining('queue=free'));

  act(() => window.history.forward());
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Мои · 1' })).toHaveAttribute('aria-selected', 'true'));
  expect(screen.getAllByRole('link', { name: 'К списку' })[0]).toHaveAttribute('href', expect.stringContaining('queue=mine'));
});

it('keeps the queue and the open request on a transient poll failure, clears them when access is lost', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    window.history.replaceState(null, '', '?request=2');
    let status = 200;
    server.use(http.get('/api/supply', () => status === 200
      ? HttpResponse.json({ requests: [card(2, { title: 'Клапан просроченный', contact_name: 'Пётр' })] })
      : HttpResponse.json({ detail: status === 500 ? 'Сбой сервера' : 'Доска снабжения недоступна.' }, { status })));
    render(<SupplyWorkspace requestId={2} />);
    const detail = await screen.findByRole('region', { name: 'Карточка заявки' });
    expect(await within(detail).findByText('Пётр')).toBeInTheDocument();

    status = 500;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await screen.findByText('Сбой сервера')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Карточка заявки' })).getByText('Пётр')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Свободные · 1' })).toBeInTheDocument();

    status = 403;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await screen.findByText('Доска снабжения недоступна.')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /^Свободные/ })).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});
