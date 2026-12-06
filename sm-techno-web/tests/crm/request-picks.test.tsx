import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestPicksButton } from '@/components/requests/request-picks-sheet';
import { LEGACY_COMPANY_ID } from '@/lib/company-context';
import {
  addPick, loadPicks, picksStorageKey, savePicks, type RequestPick,
} from '@/lib/request-picks';
import { server } from '../auth/server';

const auth = vi.hoisted(() => ({ role: 'manager', companyId: 'company', userId: 2 }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    companyId: auth.companyId, user: { id: auth.userId }, company: { id: auth.companyId, role: auth.role },
  }),
}));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router, usePathname: () => '/stock', useSearchParams: () => new URLSearchParams(),
}));

const pick = (patch: Partial<RequestPick> = {}): RequestPick => ({
  key: '11:3', source: 'stock', itemId: 11, warehouseId: 3, warehouseName: 'Основной', article: 'ТО-500', name: 'Фильтр масляный',
  brand: 'Mann', qty: 2, priceVat: 1200, stockQty: 5, ...patch,
});
const client = { id: 5, name: 'ООО «Карьер»', phone: null, contact_person: null };
const request = (id: number, patch: object = {}) => ({
  id, request_number: `CMT-000${id}`, title: `Заявка ${id}`, client_id: 5, client_name: client.name, can_write: true, archived_at: null, ...patch,
});

beforeEach(() => {
  auth.role = 'manager';
  auth.companyId = 'company';
  window.localStorage.clear();
  router.push.mockClear();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => vi.unstubAllGlobals());

describe('выбранные позиции в localStorage (ключ и суммирование — по interfaces.md F1)', () => {
  it('хранятся под ключом компании и пользователя и не видны в другой компании', () => {
    expect(picksStorageKey('company', 2)).toBe('sm-techno-request-picks:company:2');
    savePicks('company', 2, [pick()]);
    expect(loadPicks('company', 2)).toEqual([pick()]);
    expect(loadPicks('other', 2)).toEqual([]);
    expect(loadPicks('company', 3)).toEqual([]);
    expect(window.localStorage.getItem('sm-techno-request-picks:company:2')).not.toBeNull();
  });

  it('тот же товар и склад суммирует количество, другой склад — отдельная позиция', () => {
    const sum = addPick([pick({ qty: 2 })], pick({ qty: 3 }));
    expect(sum).toHaveLength(1);
    expect(sum[0].qty).toBe(5);
    const other = addPick(sum, pick({ key: '11:4', warehouseId: 4, qty: 1 }));
    expect(other.map((item) => [item.key, item.qty])).toEqual([['11:3', 5], ['11:4', 1]]);
  });

  it('повреждённая запись и позиции с неверным количеством отбрасываются', () => {
    window.localStorage.setItem(picksStorageKey('company', 2), JSON.stringify([pick(), { ...pick({ key: '12:3' }), qty: 0 }, 'мусор']));
    expect(loadPicks('company', 2).map((item) => item.key)).toEqual(['11:3']);
    window.localStorage.setItem(picksStorageKey('company', 2), '{не json');
    expect(loadPicks('company', 2)).toEqual([]);
  });
});

async function openSheet(user: ReturnType<typeof userEvent.setup>, name = 'В заявку · 1') {
  await user.click(await screen.findByRole('button', { name }));
  return screen.findByRole('dialog', { name: 'Выбранные позиции' });
}

async function chooseClient(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  await user.type(within(dialog).getByRole('searchbox'), 'Карьер{Enter}');
  await user.click(await within(dialog).findByRole('button', { name: client.name }));
}

function mockClient(requests: object[] = []) {
  server.use(
    http.get('/api/requests/clients', () => HttpResponse.json({ clients: [client] })),
    http.get('/api/requests', () => HttpResponse.json({ requests, can_create: true, can_manage_stages: false })),
  );
}

describe('шторка «Выбранные позиции»', () => {
  it('пустая панель объясняет, откуда брать позиции', async () => {
    render(<RequestPicksButton />);
    const dialog = await openSheet(userEvent.setup(), 'В заявку');
    expect(within(dialog).getByText('Выбранных позиций нет.')).toBeInTheDocument();
    expect(within(dialog).getByText(/кнопкой «В заявку» на «Остатках»/)).toBeInTheDocument();
  });

  it('показывает предупреждения про цену и остаток и подпись про наличие', async () => {
    savePicks('company', 2, [
      pick({ key: '11:3', qty: 9, stockQty: 5 }),
      pick({ key: '12:no-warehouse', itemId: 12, warehouseId: null, warehouseName: '', name: 'Прокладка', priceVat: null, stockQty: null }),
    ]);
    let previewed: unknown;
    server.use(http.post('/api/requests/line-prices', async ({ request: incoming }) => {
      previewed = await incoming.json();
      return HttpResponse.json({ lines: [
        { item_id: 11, warehouse_id: 3, name: 'Фильтр масляный', sale_price_vat: 1200, price_source: 'warehouse', needs_supply: false },
        { item_id: 12, warehouse_id: null, name: 'Прокладка уплотнительная', sale_price_vat: null, price_source: 'none', needs_supply: true },
      ] });
    }));
    render(<RequestPicksButton />);
    const dialog = await openSheet(userEvent.setup(), 'В заявку · 2');
    expect(await within(dialog).findByText('Прокладка уплотнительная')).toBeInTheDocument();
    expect(previewed).toEqual({ lines: [
      { source: 'stock', item_id: 11, warehouse_id: 3, qty: 1 },
      { source: 'stock', item_id: 12, warehouse_id: null, qty: 1 },
    ] });
    expect(within(dialog).getByText('Больше остатка на момент выбора')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Цены нет — уйдёт в снабжение')).toHaveLength(1);
    expect(within(dialog).getByText('Наличие не резервируется и подтверждается отдельно.')).toBeInTheDocument();
  });

  it('цену показывает по ответу сервера: склад вне клиентского прайса цены не даёт', async () => {
    savePicks('company', 2, [pick({ key: '11:3', priceVat: 1500 })]);
    server.use(http.post('/api/requests/line-prices', () => HttpResponse.json({ lines: [
      { item_id: 11, warehouse_id: 3, name: 'Фильтр масляный', sale_price_vat: null, price_source: 'none', needs_supply: true },
    ] })));
    render(<RequestPicksButton />);
    const dialog = await openSheet(userEvent.setup(), 'В заявку · 1');
    expect(await within(dialog).findByText('Цены нет — уйдёт в снабжение')).toBeInTheDocument();
    expect(within(dialog).queryByText(/1\s?500/)).not.toBeInTheDocument();
  });

  it('правит количество и убирает позицию', async () => {
    savePicks('company', 2, [pick(), pick({ key: '12:3', itemId: 12, name: 'Прокладка' })]);
    render(<RequestPicksButton />);
    const user = userEvent.setup();
    const dialog = await openSheet(user, 'В заявку · 2');
    const qty = within(dialog).getByRole('textbox', { name: 'Количество: Фильтр масляный' });
    await user.clear(qty);
    await user.type(qty, '4');
    await user.tab();
    expect(loadPicks('company', 2)[0].qty).toBe(4);
    await user.click(within(dialog).getByRole('button', { name: 'Убрать Прокладка' }));
    expect(loadPicks('company', 2).map((item) => item.key)).toEqual(['11:3']);
  });

  it('создаёт новую заявку с позициями и открывает её; выбор очищается', async () => {
    savePicks('company', 2, [pick()]);
    mockClient();
    let body: Record<string, unknown> | undefined;
    server.use(http.post('/api/requests', async ({ request: incoming }) => {
      body = await incoming.json() as Record<string, unknown>;
      return HttpResponse.json({ request: request(9) });
    }));
    render(<RequestPicksButton />);
    const user = userEvent.setup();
    const dialog = await openSheet(user);
    await chooseClient(user, dialog);
    expect(await within(dialog).findByRole('radio', { name: 'Новая заявка' })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Добавить в заявку' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/requests?request=9&companyId=company'));
    expect(body).toMatchObject({
      client_id: 5, lines: [{ source: 'stock', item_id: 11, warehouse_id: 3, qty: 2 }],
    });
    expect(String(body?.operation_key)).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(body?.lines).toEqual([{ source: 'stock', item_id: 11, warehouse_id: 3, qty: 2 }]);
    expect(loadPicks('company', 2)).toEqual([]);
  });

  it('у СМ ТЕХНО ссылка на заявку без параметра компании', async () => {
    auth.companyId = LEGACY_COMPANY_ID;
    savePicks(LEGACY_COMPANY_ID, 2, [pick()]);
    mockClient();
    server.use(http.post('/api/requests', () => HttpResponse.json({ request: request(9) })));
    render(<RequestPicksButton />);
    const user = userEvent.setup();
    const dialog = await openSheet(user);
    await chooseClient(user, dialog);
    await user.click(await within(dialog).findByRole('button', { name: 'Добавить в заявку' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/requests?request=9'));
  });

  it('добавляет в открытую заявку клиента с правом записи, чужие и архивные не предлагает', async () => {
    savePicks('company', 2, [pick()]);
    mockClient([request(7), request(8, { can_write: false }), request(6, { archived_at: '2026-12-01T00:00:00' })]);
    let called = '';
    let body: Record<string, unknown> | undefined;
    server.use(http.post('/api/requests/7/lines', async ({ request: incoming }) => {
      called = incoming.url;
      body = await incoming.json() as Record<string, unknown>;
      return HttpResponse.json({ lines: [], added_ids: [1] });
    }));
    render(<RequestPicksButton />);
    const user = userEvent.setup();
    const dialog = await openSheet(user);
    await chooseClient(user, dialog);
    await user.click(await within(dialog).findByRole('radio', { name: /Заявка №CMT-0007/ }));
    expect(within(dialog).queryByRole('radio', { name: /CMT-0008/ })).toBeNull();
    expect(within(dialog).queryByRole('radio', { name: /CMT-0006/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Добавить в заявку' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/requests?request=7&companyId=company'));
    expect(called).toContain('/api/requests/7/lines');
    expect(body?.lines).toEqual([{ source: 'stock', item_id: 11, warehouse_id: 3, qty: 2 }]);
  });

  it('повтор после ошибки идёт с тем же ключом, изменённый выбор — с новым', async () => {
    savePicks('company', 2, [pick()]);
    mockClient();
    const keys: string[] = [];
    let fail = 2;
    server.use(http.post('/api/requests', async ({ request: incoming }) => {
      keys.push(((await incoming.json()) as { operation_key: string }).operation_key);
      if (fail-- > 0) return HttpResponse.json({ detail: 'Сеть недоступна.' }, { status: 503 });
      return HttpResponse.json({ request: request(9) });
    }));
    render(<RequestPicksButton />);
    const user = userEvent.setup();
    const dialog = await openSheet(user);
    await chooseClient(user, dialog);
    const submit = await within(dialog).findByRole('button', { name: 'Добавить в заявку' });
    await user.click(submit);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Сеть недоступна.');
    await user.click(within(dialog).getByRole('button', { name: 'Добавить в заявку' }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).toBe(keys[0]);

    const qty = within(dialog).getByRole('textbox', { name: 'Количество: Фильтр масляный' });
    await user.clear(qty);
    await user.type(qty, '7');
    await user.tab();
    await user.click(within(dialog).getByRole('button', { name: 'Добавить в заявку' }));
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('двойной клик отправляет заявку один раз', async () => {
    savePicks('company', 2, [pick()]);
    mockClient();
    let posts = 0;
    server.use(http.post('/api/requests', async () => {
      posts += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return HttpResponse.json({ request: request(9) });
    }));
    render(<RequestPicksButton />);
    const user = userEvent.setup();
    const dialog = await openSheet(user);
    await chooseClient(user, dialog);
    await user.dblClick(await within(dialog).findByRole('button', { name: 'Добавить в заявку' }));
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(posts).toBe(1);
  });

  it.each(['observer', 'supplier'])('роль %s кнопку «В заявку» не видит', (role) => {
    auth.role = role;
    savePicks('company', 2, [pick()]);
    render(<RequestPicksButton />);
    expect(screen.queryByRole('button', { name: /В заявку/ })).toBeNull();
  });
});
