import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { managerPrimaryAction, requestStep } from '@/components/requests/request-detail';
import { RequestDealDestination } from '@/components/requests/request-deal';
import { RequestsWorkspace } from '@/components/requests/requests-workspace';
import { duePresets, RequestChat } from '@/components/supply/request-chat';
import { clearRequestDrafts, requestDraftKey } from '@/components/supply/request-drafts';
import { setActiveCompanyId } from '@/lib/company-context';
import { server } from '../auth/server';

// Навигация с настоящим URL: вкладки «Карточка / Чат / Файлы» и handoff=1 живут в адресе.
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const go = (url: string) => {
    window.history.replaceState(null, '', url);
    listeners.forEach((listener) => listener());
  };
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

const auth = vi.hoisted(() => ({ role: 'manager', userId: 2, isLegacy: true }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    companyId: 'company', user: { id: auth.userId },
    company: { id: 'company', role: auth.role, isLegacy: auth.isLegacy },
  }),
}));
vi.mock('@/components/settings/telegram/request-telegram-settings', () => ({ RequestTelegramSettings: () => null }));

const HOUR = 3_600_000;
const date = '2026-12-03T08:15:00';
const stages = [{ id: 1, name: 'Новые' }, { id: 2, name: 'Уточнение' }, { id: 3, name: 'Подбор / КП' }];
const base = {
  id: 7, title: 'Фильтры ТО-500', contact_name: 'Иван Петров', contact_phone: '', client_id: 5, client_name: 'ООО «Карьер»',
  stage_id: 1, creator_user_id: 2, creator_name: 'Алексей Менеджеров', created_at: date, updated_at: date,
  archived_at: null as string | null, archive_reason: null as string | null, can_write: true, can_delete: false,
};
const listFields = {
  supply_status: null as string | null, assignee_name: null as string | null, answered_at: null as string | null,
  answer_unread: false, unread_count: 0, activity_at: date, due_at: null as string | null, first_unread_message_id: null as number | null,
};
const sent = { sent_at: date, due_at: null as string | null, assignee_name: 'Борис Снабженцев', claimed_at: date, answered_at: null as string | null };
const handoffMessage = { id: 11, kind: 'handoff', body: 'Комплект ТО', actor_user_id: 2, actor_name: 'Алексей Менеджеров', created_at: date, files: [] };
const answerMessage = {
  id: 12, kind: 'answer', body: 'Цена 12 000 ₽, срок 3 дня', actor_user_id: 9, actor_name: 'Борис Снабженцев', created_at: date,
  files: [{ id: 31, filename: 'answer.pdf', size: 2048 }],
};

function thread(extra: object = {}) {
  return {
    messages: [] as object[], before: null, supply: null as object | null, personal_message_count: null,
    can_handoff: false, can_chat: false, can_claim: false, can_answer: false, can_read_mark: true,
    can_release: false, can_reopen: false, can_change_due: false, ...extra,
  };
}

type Calls = {
  stage: unknown[]; reopen: { body: string; operation_key: string; expected_answer_id: number }[]; due: { due_at: string | null }[];
  restore: number; detail: number; messages: number; handoff: string[]; messagePosts: string[];
};

const stockLine = {
  id: 1, position: 1, source: 'stock', item_id: 11, article: 'ТО-500', name: 'Фильтр масляный', brand: 'Mann', unit_name: 'шт', qty: 2,
  warehouse_id: 3, warehouse_name: 'Основной', stock_qty_snapshot: 5, sale_price_vat: 1200, price_source: 'warehouse', needs_supply: false,
  note: '', supply_purchase_price_vat: null, supply_delivery_time: '', supply_note: '', created_at: date, updated_at: date,
};

function mockApi(options: { request?: object; listed?: object | null; thread?: () => object; deal?: object; lines?: object[]; offers?: object; events?: object[] } = {}) {
  const request = { ...base, ...options.request };
  const calls: Calls = { stage: [], reopen: [], due: [], restore: 0, detail: 0, messages: 0, handoff: [], messagePosts: [] };
  const listed = options.listed === null ? [] : [{ ...request, ...listFields, ...options.listed }];
  server.use(
    http.get('/api/requests', () => HttpResponse.json({ requests: listed, can_create: true, can_manage_stages: false })),
    http.get('/api/requests/stages', () => HttpResponse.json({ stages })),
    http.get('/api/requests/7', () => {
      calls.detail += 1;
      return HttpResponse.json({
        request, events: options.events ?? [{ id: 1, kind: 'created', body: '', actor_name: 'Алексей Менеджеров', created_at: date }],
      });
    }),
    http.get('/api/requests/7/messages', () => {
      calls.messages += 1;
      return HttpResponse.json(options.thread?.() ?? thread());
    }),
    http.post('/api/requests/7/messages', async ({ request: incoming }) => {
      calls.messagePosts.push(await incoming.text());
      return HttpResponse.json({ message_id: 40 });
    }),
    http.post('/api/requests/7/messages/read', () => HttpResponse.json({ ok: true })),
    http.get('/api/requests/7/lines', () => HttpResponse.json({ lines: options.lines ?? [], can_edit: request.can_write })),
    http.get('/api/requests/7/offers', () => HttpResponse.json(options.offers ?? { offers: [], can_create: true, create_blocker: null })),
    http.get('/api/requests/7/deal', () => HttpResponse.json(options.deal ?? { deal: null, canCreate: true })),
    http.patch('/api/requests/7/stage', async ({ request: incoming }) => {
      calls.stage.push(await incoming.json());
      return HttpResponse.json({ request });
    }),
    http.post('/api/requests/7/supply/reopen', async ({ request: incoming }) => {
      calls.reopen.push(await incoming.json() as Calls['reopen'][number]);
      return HttpResponse.json({ supply: sent });
    }),
    http.patch('/api/requests/7/supply/due', async ({ request: incoming }) => {
      calls.due.push(await incoming.json() as Calls['due'][number]);
      return HttpResponse.json({ supply: sent });
    }),
    http.post('/api/requests/7/restore', () => {
      calls.restore += 1;
      return HttpResponse.json({ request: { ...request, archived_at: null } });
    }),
    http.post('/api/requests/7/handoff', async ({ request: incoming }) => {
      // Тело multipart читаем текстом: File из jsdom не разбирается FormData-парсером Node.
      calls.handoff.push(await incoming.text());
      return HttpResponse.json({ message_id: 41 });
    }),
  );
  return calls;
}

function viewport(mobile: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: mobile, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
}

async function openMenuItem(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('button', { name: 'Действия с заявкой' }));
  const menu = await screen.findByRole('dialog', { name: 'Действия с заявкой' });
  await user.click(within(menu).getByRole('button', { name }));
}

beforeEach(() => {
  auth.role = 'manager';
  auth.userId = 2;
  auth.isLegacy = true;
  setActiveCompanyId('company');
  viewport(true);
  class ViewportObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('IntersectionObserver', ViewportObserver);
  vi.stubGlobal('ResizeObserver', ViewportObserver);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearRequestDrafts();
});

describe('степпер и основная кнопка по состоянию (разобрано по спецификации, истории 2 и 16)', () => {
  it('степпер «Создана → Снабжение → Ответ → Сделка»', () => {
    expect(requestStep('none', false)).toBe(0);
    expect(requestStep('pending', false)).toBe(1);
    expect(requestStep('claimed', false)).toBe(1);
    expect(requestStep('answered', false)).toBe(2);
    expect(requestStep('answered', true)).toBe(3);
    expect(requestStep('none', true)).toBe(3);
  });

  it('одна основная кнопка из четырёх вариантов', () => {
    const common = { archived: false, canWrite: true, clientLinked: true, hasDeal: false, unread: 0, answerUnread: false };
    expect(managerPrimaryAction({ ...common, status: 'none', canHandoff: true, canChat: false })?.label).toBe('Отправить в снабжение');
    expect(managerPrimaryAction({ ...common, status: 'claimed', canHandoff: false, canChat: true, unread: 2 })?.label).toBe('Ответить снабжению (2)');
    expect(managerPrimaryAction({ ...common, status: 'answered', canHandoff: false, canChat: true, unread: 1, answerUnread: true })?.label).toBe('Открыть ответ');
    expect(managerPrimaryAction({ ...common, status: 'answered', canHandoff: false, canChat: true })?.label).toBe('Создать сделку');
    expect(managerPrimaryAction({ ...common, status: 'answered', canHandoff: false, canChat: true, hasDeal: true })).toBeNull();
    expect(managerPrimaryAction({ ...common, status: 'answered', canHandoff: false, canChat: true, clientLinked: false, unread: 3 })?.label)
      .toBe('Ответить снабжению (3)');
    expect(managerPrimaryAction({ ...common, status: 'none', canHandoff: true, canChat: false, archived: true })).toBeNull();
  });

  it('«Создать КП» не предлагается, если сервер сообщил, что сохранение КП не пройдёт', () => {
    const common = { archived: false, canWrite: true, clientLinked: true, hasDeal: false, unread: 0, answerUnread: false };
    const ready = { ...common, status: 'answered' as const, canHandoff: false, canChat: true, lineCount: 1, linesNeedSupply: 1, offerCount: 0 };
    expect(managerPrimaryAction(ready)?.label).toBe('Создать КП');
    expect(managerPrimaryAction({ ...ready, offerBlocked: true })?.label).toBe('Создать сделку');
    expect(managerPrimaryAction({ ...ready, status: 'none', canHandoff: true, linesNeedSupply: 0, offerBlocked: true })?.label)
      .toBe('Отправить в снабжение');
  });

  it('пресеты срока считаются от текущего времени, «Сегодня до 18:00» пропадает вечером', () => {
    const morning = new Date(2026, 11, 4, 10, 30);
    expect(duePresets(morning).map(({ label, value }) => [label, value])).toEqual([
      ['Через 2 ч', '2026-12-04T12:30'],
      ['Сегодня до 18:00', '2026-12-04T18:00'],
      ['Завтра до 12:00', '2026-12-05T12:00'],
    ]);
    expect(duePresets(new Date(2026, 11, 4, 19, 0)).map(({ label }) => label)).toEqual(['Через 2 ч', 'Завтра до 12:00']);
  });
});

describe('карточка заявки менеджера', () => {
  it('показывает ответ снабжения на «Карточке» со «Создать сделку» внутри и отмечает шаг «Ответ»', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    mockApi({
      listed: { supply_status: 'answered', answered_at: date, assignee_name: 'Борис Снабженцев' },
      thread: () => thread({ supply: { ...sent, answered_at: date }, can_chat: true, can_reopen: true, last_answer_id: answerMessage.id, messages: [handoffMessage, answerMessage] }),
    });
    render(<RequestsWorkspace />);
    const answer = await screen.findByRole('region', { name: 'Ответ снабжения' });
    expect(within(answer).getByText('Цена 12 000 ₽, срок 3 дня')).toBeInTheDocument();
    expect(within(answer).getByText(/Борис Снабженцев/)).toBeInTheDocument();
    expect(within(answer).getByRole('button', { name: 'Скачать answer.pdf' })).toBeInTheDocument();
    expect(await within(answer).findByRole('button', { name: 'Создать сделку' })).toBeInTheDocument();
    const steps = screen.getByRole('list', { name: 'Ход заявки' });
    expect(within(steps).getByText('Ответ').closest('li')).toHaveAttribute('aria-current', 'step');
    // На телефоне «Создать сделку» одна — в блоке ответа; липкая полоса её не дублирует.
    expect(screen.getAllByRole('button', { name: 'Создать сделку' })).toHaveLength(1);
    expect(screen.queryByRole('group', { name: 'Основное действие' })).toBeNull();
  });

  it('на десктопе основная кнопка «Создать сделку» остаётся в шапке заявки', async () => {
    viewport(false);
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    mockApi({
      listed: { supply_status: 'answered', answered_at: date, assignee_name: 'Борис Снабженцев' },
      thread: () => thread({ supply: { ...sent, answered_at: date }, can_chat: true, last_answer_id: answerMessage.id, messages: [handoffMessage, answerMessage] }),
    });
    render(<RequestsWorkspace />);
    const primary = await screen.findByRole('group', { name: 'Основное действие' });
    expect(await within(primary).findByRole('button', { name: 'Создать сделку' })).toBeInTheDocument();
    expect(await screen.findByText('Цена 12 000 ₽, срок 3 дня')).toBeInTheDocument();
  });

  it('неотправленное КП: главная кнопка «Отметить отправку» открывает шторку и шлёт отметку', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    const marked: unknown[] = [];
    mockApi({
      request: { line_count: 1, lines_need_supply: 0, offer_count: 1, latest_offer: { id: 41, number: 'КП-41', status: 'Создано', sent_at: null, stage: 'draft' } },
      listed: { supply_status: 'answered', answered_at: date, assignee_name: 'Борис Снабженцев', line_count: 1, lines_need_supply: 0, offer_count: 1,
        latest_offer: { id: 41, number: 'КП-41', status: 'Создано', sent_at: null, stage: 'draft' } },
      thread: () => thread({ supply: { ...sent, answered_at: date }, can_chat: true, last_answer_id: answerMessage.id, messages: [handoffMessage, answerMessage] }),
    });
    server.use(http.post('/api/commercial-offers/41/mark-sent', async ({ request }) => {
      marked.push(await request.json());
      return HttpResponse.json({ offer: { id: 41 }, lines: [] });
    }));
    const user = userEvent.setup();
    render(<RequestsWorkspace />);
    const bar = await screen.findByRole('group', { name: 'Основное действие' });
    await user.click(await within(bar).findByRole('button', { name: 'Отметить отправку' }));
    const dialog = await screen.findByRole('dialog', { name: 'Отметить отправку' });
    await user.click(within(dialog).getByRole('button', { name: 'Отметить отправленным' }));
    await waitFor(() => expect(marked).toEqual([{ sentTo: '', notes: '' }]));
  });

  it('после ответа снабжения основная кнопка — «Создать КП», ведёт в редактор заявки', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    mockApi({
      request: { line_count: 1, lines_need_supply: 1, offer_count: 0 },
      lines: [{ ...stockLine, needs_supply: true, supply_purchase_price_vat: 900, supply_delivery_time: '3 дня' }],
      listed: { supply_status: 'answered', answered_at: date, assignee_name: 'Борис Снабженцев', line_count: 1, lines_need_supply: 1, offer_count: 0 },
      thread: () => thread({ supply: { ...sent, answered_at: date }, can_chat: true, last_answer_id: answerMessage.id, messages: [handoffMessage, answerMessage] }),
    });
    render(<RequestsWorkspace />);
    const primary = await screen.findByRole('group', { name: 'Основное действие' });
    const create = await within(primary).findByRole('link', { name: 'Создать КП' });
    expect(create).toHaveAttribute('href', '/commercial-offers/new?request=7&companyId=company');
    const lines = await screen.findByRole('region', { name: 'Позиции заявки' });
    expect(await within(lines).findByText('Срок поставки')).toBeInTheDocument();
    expect(within(lines).queryByText('Закупка (снабжение)')).not.toBeInTheDocument();
    expect(within(await screen.findByRole('region', { name: 'КП заявки' })).getByRole('link', { name: 'Создать КП' })).toBeInTheDocument();
    // «Создать сделку» остаётся доступной в блоке ответа.
    expect(await screen.findByRole('button', { name: 'Создать сделку' })).toBeInTheDocument();
  });

  it('новые события позиций и КП подписаны по-русски', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    const event = (id: number, kind: string, body: string) => ({ id, kind, body, actor_name: 'Алексей Менеджеров', created_at: date });
    mockApi({
      events: [
        event(1, 'lines_added', '2'), event(2, 'line_changed', '«Фильтр»'),
        event(3, 'line_removed', '«Фильтр»'), event(4, 'offer_created', 'КП-20261205-0001'),
        event(5, 'offer_sent', 'КП-20261205-0001'),
      ],
    });
    render(<RequestsWorkspace />);
    const history = (await screen.findByRole('heading', { name: 'История' })).closest('section') as HTMLElement;
    // Каждая запись называет событие один раз: подпись из словаря и тело события без повтора подписи.
    for (const line of ['Добавлены позиции · 2', 'Изменена позиция · «Фильтр»', 'Удалена позиция · «Фильтр»',
      'Создано КП · КП-20261205-0001', 'КП отмечено отправленным · КП-20261205-0001']) {
      expect(await within(history).findByText((_, node) => node?.tagName === 'P' && node.textContent === line)).toBeInTheDocument();
    }
    expect(within(history).queryByText('Изменение заявки')).toBeNull();
  });

  it('при непрочитанных ответах снабжения ведёт в чат к первому непрочитанному', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    mockApi({
      listed: { supply_status: 'claimed', unread_count: 2, first_unread_message_id: 15 },
      thread: () => thread({ supply: sent, can_chat: true, can_change_due: true, messages: [handoffMessage] }),
    });
    render(<RequestsWorkspace />);
    const primary = await screen.findByRole('group', { name: 'Основное действие' });
    const reply = await within(primary).findByRole('link', { name: 'Ответить снабжению (2)' });
    const href = new URL(reply.getAttribute('href')!, 'https://x.invalid');
    expect(href.searchParams.get('tab')).toBe('chat');
    expect(href.searchParams.get('message')).toBe('15');
  });

  it('переносит этап из меню «⋯» одним выбором, без select и «Подтвердить»', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    const calls = mockApi();
    const user = userEvent.setup();
    render(<RequestsWorkspace />);
    await openMenuItem(user, 'Переместить');
    const sheet = await screen.findByRole('dialog', { name: 'Переместить заявку' });
    expect(within(sheet).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Подтвердить' })).not.toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: /Уточнение/ }));
    await waitFor(() => expect(calls.stage).toEqual([{ stage_id: 2, expected_stage_id: 1 }]));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Переместить заявку' })).not.toBeInTheDocument());
  });

  it('десктоп: клик по этапу в ряду над заявкой переносит её', async () => {
    viewport(false);
    window.history.replaceState(null, '', '/requests?request=7');
    const calls = mockApi();
    const user = userEvent.setup();
    render(<RequestsWorkspace />);
    const row = await screen.findByRole('region', { name: 'Этапы заявок' });
    expect(await screen.findByRole('heading', { name: 'Фильтры ТО-500' })).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: /^Подбор \/ КП/ }));
    await waitFor(() => expect(calls.stage).toEqual([{ stage_id: 3, expected_stage_id: 1 }]));
  });

  it('«Запросить повторно» отправляет текст со своим ключом операции и обновляет переписку и историю', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    const calls = mockApi({
      listed: { supply_status: 'answered', answered_at: date },
      thread: () => thread({ supply: { ...sent, answered_at: date }, can_chat: true, can_reopen: true, last_answer_id: answerMessage.id, messages: [handoffMessage, answerMessage] }),
    });
    const user = userEvent.setup();
    render(<RequestsWorkspace />);
    await screen.findByRole('region', { name: 'Ответ снабжения' });
    const before = { detail: calls.detail, messages: calls.messages };
    await openMenuItem(user, 'Запросить повторно');
    const sheet = await screen.findByRole('dialog', { name: 'Запросить повторно' });
    await user.type(within(sheet).getByLabelText('Что уточнить'), 'Нужна цена с доставкой');
    await user.click(within(sheet).getByRole('button', { name: 'Запросить повторно' }));
    await waitFor(() => expect(calls.reopen).toHaveLength(1));
    expect(calls.reopen[0].body).toBe('Нужна цена с доставкой');
    expect(calls.reopen[0].operation_key).toMatch(/^reopen-/);
    expect(calls.reopen[0].expected_answer_id).toBe(answerMessage.id);
    await waitFor(() => expect(calls.detail).toBeGreaterThan(before.detail));
    await waitFor(() => expect(calls.messages).toBeGreaterThan(before.messages));
  });

  it('при конфликте переноса обновляет фактический этап и оставляет выбор открытым', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    const calls = mockApi();
    let stage = base.stage_id;
    let detailReads = 0;
    server.use(
      http.get('/api/requests/7', () => {
        detailReads += 1;
        return HttpResponse.json({ request: { ...base, stage_id: stage }, events: [] });
      }),
      http.patch('/api/requests/7/stage', async ({ request }) => {
        calls.stage.push(await request.json());
        stage = 3;
        return HttpResponse.json({ detail: 'Этап заявки уже изменился.' }, { status: 409 });
      }),
    );
    const user = userEvent.setup();
    render(<RequestsWorkspace />);
    await openMenuItem(user, 'Переместить');
    const sheet = await screen.findByRole('dialog', { name: 'Переместить заявку' });
    const initialReads = detailReads;
    await user.click(within(sheet).getByRole('button', { name: 'Уточнение' }));
    expect(await within(sheet).findByRole('button', { name: /^Подбор \/ КП/, pressed: true })).toBeInTheDocument();
    expect(within(sheet).getByRole('alert')).toHaveTextContent('Проверьте текущий этап');
    expect(calls.stage).toEqual([{ stage_id: 2, expected_stage_id: 1 }]);
    expect(detailReads).toBe(initialReads + 1);
    expect(screen.queryByText(/перемещена в этап/)).not.toBeInTheDocument();
  });

  it('показывает новый ответ при конфликте уточнения и привязывает текст к нему по явному выбору', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    const replacement = { ...answerMessage, id: 13, body: 'Новый ответ с доставкой', files: [] };
    let currentAnswer = answerMessage;
    const calls = mockApi({
      listed: { supply_status: 'answered', answered_at: date },
      thread: () => thread({
        supply: { ...sent, answered_at: date }, can_chat: true, can_reopen: true,
        last_answer_id: currentAnswer.id, messages: [handoffMessage, currentAnswer],
      }),
    });
    server.use(http.post('/api/requests/7/supply/reopen', async ({ request }) => {
      calls.reopen.push(await request.json() as Calls['reopen'][number]);
      if (calls.reopen.length === 1) {
        currentAnswer = replacement;
        return HttpResponse.json({ detail: 'Снабжение уже отправило новый ответ.' }, { status: 409 });
      }
      return HttpResponse.json({ supply: sent });
    }));
    const user = userEvent.setup();
    render(<RequestsWorkspace />);
    await screen.findByRole('region', { name: 'Ответ снабжения' });
    await openMenuItem(user, 'Запросить повторно');
    const sheet = await screen.findByRole('dialog', { name: 'Запросить повторно' });
    const input = within(sheet).getByLabelText('Что уточнить');
    await user.type(input, 'Уточните срок');
    const submit = within(sheet).getByRole('button', { name: 'Запросить повторно' });
    await user.click(submit);

    expect(await within(sheet).findByText(replacement.body)).toBeInTheDocument();
    expect(input).toHaveValue('Уточните срок');
    expect(submit).toBeDisabled();
    expect(calls.reopen).toHaveLength(1);
    expect(calls.reopen[0].expected_answer_id).toBe(answerMessage.id);

    await user.click(within(sheet).getByRole('button', { name: 'Уточнить новый ответ' }));
    expect(calls.reopen).toHaveLength(1);
    expect(submit).toBeEnabled();
    await user.click(submit);
    await waitFor(() => expect(calls.reopen).toHaveLength(2));
    expect(calls.reopen[1]).toMatchObject({ expected_answer_id: replacement.id, body: 'Уточните срок' });
    expect(calls.reopen[1].operation_key).not.toBe(calls.reopen[0].operation_key);
  });

  it('«Изменить срок»: прошедшее время — ошибка до отправки, пресет уходит в API', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    const calls = mockApi({
      listed: { supply_status: 'claimed' },
      thread: () => thread({ supply: sent, can_chat: true, can_change_due: true, messages: [handoffMessage] }),
    });
    const user = userEvent.setup();
    render(<RequestsWorkspace />);
    await openMenuItem(user, 'Изменить срок');
    const sheet = await screen.findByRole('dialog', { name: 'Изменить срок ответа' });
    await user.click(within(sheet).getByRole('button', { name: 'Свой срок' }));
    const past = new Date(Date.now() - 2 * HOUR);
    const pad = (value: number) => String(value).padStart(2, '0');
    const local = `${past.getFullYear()}-${pad(past.getMonth() + 1)}-${pad(past.getDate())}T${pad(past.getHours())}:${pad(past.getMinutes())}`;
    const input = within(sheet).getByLabelText('Дата и время ответа');
    await user.clear(input);
    await user.type(input, local);
    await user.click(within(sheet).getByRole('button', { name: 'Сохранить срок' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Срок ответа уже прошёл');
    expect(calls.due).toHaveLength(0);

    await user.click(within(sheet).getByRole('button', { name: 'Завтра до 12:00' }));
    await user.click(within(sheet).getByRole('button', { name: 'Сохранить срок' }));
    await waitFor(() => expect(calls.due).toHaveLength(1));
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(12, 0, 0, 0);
    expect(calls.due[0].due_at).toBe(tomorrow.toISOString());
  });

  it('временный сбой опроса карточки не стирает ввод в шторке, потеря доступа убирает карточку', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      window.history.replaceState(null, '', '/requests?request=7&tab=card');
      mockApi({
        listed: { supply_status: 'answered', answered_at: date },
        thread: () => thread({ supply: { ...sent, answered_at: date }, can_chat: true, can_reopen: true, last_answer_id: answerMessage.id, messages: [handoffMessage, answerMessage] }),
      });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<RequestsWorkspace />);
      await screen.findByRole('region', { name: 'Ответ снабжения' });
      await openMenuItem(user, 'Запросить повторно');
      const sheet = await screen.findByRole('dialog', { name: 'Запросить повторно' });
      await user.type(within(sheet).getByLabelText('Что уточнить'), 'Нужна цена с доставкой');

      let status = 500;
      server.use(http.get('/api/requests/7', () => HttpResponse.json({ detail: status === 500 ? 'Сбой сервера' : 'Доступ к заявке прекращён.' }, { status })));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await screen.findByText('Не удалось обновить заявку. Показаны последние данные.')).toBeInTheDocument();
      const kept = screen.getByRole('dialog', { name: 'Запросить повторно' });
      expect(within(kept).getByLabelText('Что уточнить')).toHaveValue('Нужна цена с доставкой');

      status = 403;
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await screen.findByText('Доступ к заявке прекращён.')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Ответ снабжения' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('повтор отправки восстановленного черновика уходит с тем же ключом операции', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=chat');
    const calls = mockApi({ thread: () => thread({ supply: sent, can_chat: true, messages: [handoffMessage] }) });
    let fail = true;
    server.use(http.post('/api/requests/7/messages', async ({ request: incoming }) => {
      calls.messagePosts.push(await incoming.text());
      // Сервер сохранил сообщение, но ответ не дошёл до клиента.
      return fail ? HttpResponse.json({ detail: 'Нет связи' }, { status: 500 }) : HttpResponse.json({ message_id: 40 });
    }));
    const user = userEvent.setup();
    render(<RequestsWorkspace />);
    await user.type(await screen.findByRole('textbox', { name: 'Сообщение' }), 'Нужен счёт');
    await user.click(screen.getByRole('button', { name: 'Отправить сообщение' }));
    await waitFor(() => expect(calls.messagePosts).toHaveLength(1));

    nav.go('/requests?request=7&tab=card');
    nav.go('/requests?request=7&tab=chat');
    expect(await screen.findByRole('textbox', { name: 'Сообщение' })).toHaveValue('Нужен счёт');
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Отправить сообщение' }));
    await waitFor(() => expect(calls.messagePosts).toHaveLength(2));
    const key = (body: string) => /name="operation_key"\r\n\r\n([^\r\n]+)/.exec(body)?.[1];
    expect(key(calls.messagePosts[0])).toBeTruthy();
    expect(key(calls.messagePosts[1])).toBe(key(calls.messagePosts[0]));
  });

  it('при смене сотрудника не восстанавливает чужой текст, вложение или старый общий черновик', async () => {
    viewport(false);
    mockApi({ thread: () => thread({ supply: sent, can_chat: true, messages: [handoffMessage] }) });
    const user = userEvent.setup();
    const chat = () => <RequestChat companyId="company" requestId={7} scope="requests" reload={() => {}} />;
    const { rerender, unmount } = render(chat());
    await user.type(await screen.findByRole('textbox', { name: 'Сообщение' }), 'Личный черновик');
    await user.upload(screen.getByLabelText('Прикрепить файлы'), new File(['secret'], 'first.txt'));
    expect(screen.getByText('first.txt')).toBeInTheDocument();
    window.sessionStorage.setItem('request-draft:company:/api/requests/7:messages', JSON.stringify({ text: 'Общий черновик' }));
    auth.userId = 3;
    rerender(chat());
    expect(await screen.findByRole('textbox', { name: 'Сообщение' })).toHaveValue('');
    expect(screen.queryByText('first.txt')).not.toBeInTheDocument();
    unmount();
  });

  it('сверяет потерянное подтверждение и отправляет изменённые текст и вложение под новым ключом', async () => {
    viewport(false);
    mockApi({ thread: () => thread({ supply: sent, can_chat: true, messages: [handoffMessage] }) });
    const posts: string[] = [];
    const checked: string[] = [];
    server.use(
      http.get('/api/requests/7/messages/operation', ({ request }) => {
        checked.push(new URL(request.url).searchParams.get('operation_key') ?? '');
        return HttpResponse.json({ message_id: 40 });
      }),
      http.post('/api/requests/7/messages', async ({ request }) => {
        posts.push(await request.text());
        return posts.length === 1 ? HttpResponse.error() : HttpResponse.json({ message_id: 41 });
      }),
    );
    const user = userEvent.setup();
    render(<RequestChat companyId="company" requestId={7} scope="requests" reload={() => {}} />);
    const input = await screen.findByRole('textbox', { name: 'Сообщение' });
    const send = screen.getByRole('button', { name: 'Отправить сообщение' });
    await user.type(input, 'Первый текст');
    await user.click(send);
    await screen.findByRole('alert');
    expect(input).toHaveValue('Первый текст');
    await user.clear(input);
    await user.type(input, 'Исправленный текст');
    await user.upload(screen.getByLabelText('Прикрепить файлы'), new File(['changed'], 'changed.txt'));
    await user.click(send);
    await waitFor(() => expect(input).toHaveValue(''));
    const key = (body: string) => /name="operation_key"\r\n\r\n([^\r\n]+)/.exec(body)?.[1];
    expect(checked).toContain(key(posts[0]));
    expect(posts).toHaveLength(2);
    expect(key(posts[1])).toBeTruthy();
    expect(key(posts[1])).not.toBe(key(posts[0]));
    expect(posts[1]).toContain('Исправленный текст');
    expect(posts[1]).toContain('name="files"');
  });

  it('подтверждает передачу после потери HTTP-ответа и обновления переписки', async () => {
    viewport(false);
    let committed = false;
    let checks = 0;
    mockApi({ thread: () => committed ? thread({ supply: sent, messages: [handoffMessage] }) : thread({ can_handoff: true }) });
    server.use(
      http.post('/api/requests/7/handoff', () => {
        committed = true;
        return HttpResponse.error();
      }),
      http.get('/api/requests/7/messages/operation', () => {
        checks += 1;
        return checks === 1 ? HttpResponse.error() : HttpResponse.json({ message_id: 11 });
      }),
    );
    const user = userEvent.setup();
    render(<RequestChat companyId="company" requestId={7} scope="requests" reload={() => {}} />);
    await user.click(await screen.findByRole('button', { name: 'Отправить в снабжение' }));
    const sheet = await screen.findByRole('dialog', { name: 'Передача в снабжение' });
    await user.type(within(sheet).getByLabelText('Комментарий (необязательно)'), handoffMessage.body);
    await user.click(within(sheet).getByRole('button', { name: 'Отправить в снабжение' }));
    expect(await within(sheet).findByText('Не удалось проверить результат отправки. Черновик сохранён.')).toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Проверить отправку' }));
    expect(await screen.findByText(handoffMessage.body)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Передача в снабжение' })).not.toBeInTheDocument());
    expect(Object.keys(window.sessionStorage).filter((key) => key.endsWith(':handoff'))).toEqual([]);
  });

  it('восстановленный «Через 2 ч» с устаревшим временем показывается как «Свой срок»', async () => {
    window.history.replaceState(null, '', '/requests?request=7&handoff=1');
    const stale = new Date(Date.now() + HOUR);
    const pad = (value: number) => String(value).padStart(2, '0');
    const value = `${stale.getFullYear()}-${pad(stale.getMonth() + 1)}-${pad(stale.getDate())}T${pad(stale.getHours())}:${pad(stale.getMinutes())}`;
    window.sessionStorage.setItem(requestDraftKey(2, 'company', '/api/requests/7', 'handoff'),
      JSON.stringify({ text: 'Старый черновик', due: { preset: '2h', value } }));
    mockApi({ thread: () => thread({ can_handoff: true }) });
    render(<RequestsWorkspace />);
    const sheet = await screen.findByRole('dialog', { name: 'Передача в снабжение' });
    expect(within(sheet).getByLabelText('Комментарий (необязательно)')).toHaveValue('Старый черновик');
    expect(within(sheet).getByRole('button', { name: 'Через 2 ч' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(sheet).getByRole('button', { name: 'Свой срок' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(sheet).getByLabelText('Дата и время ответа')).toHaveValue(value);
    window.sessionStorage.clear();
  });

  it('архивную заявку создатель возвращает из архива', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card&preset=archived');
    const calls = mockApi({ request: { archived_at: date, archive_reason: 'Купил у конкурента', can_write: false } });
    const user = userEvent.setup();
    render(<RequestsWorkspace />);
    await user.click(await screen.findByRole('button', { name: 'Действия с заявкой' }));
    const menu = await screen.findByRole('dialog', { name: 'Действия с заявкой' });
    expect(within(menu).queryByRole('button', { name: 'В архив' })).not.toBeInTheDocument();
    await user.click(within(menu).getByRole('button', { name: 'Вернуть из архива' }));
    await waitFor(() => expect(calls.restore).toBe(1));
  });

  it('лист передачи показывает, сколько позиций уйдёт в снабжение', async () => {
    window.history.replaceState(null, '', '/requests?request=7&handoff=1');
    mockApi({
      request: { line_count: 2, lines_need_supply: 1, offer_count: 0 },
      lines: [stockLine, { ...stockLine, id: 2, name: 'Прокладка', needs_supply: true, sale_price_vat: null, price_source: 'none' }],
      thread: () => thread({ can_handoff: true }),
    });
    render(<RequestsWorkspace />);
    const sheet = await screen.findByRole('dialog', { name: 'Передача в снабжение' });
    expect(within(sheet).getByText('Уйдут в снабжение: 1 из 2 позиций')).toBeInTheDocument();
  });

  it('handoff=1 сразу открывает форму передачи', async () => {
    window.history.replaceState(null, '', '/requests?request=7&handoff=1');
    mockApi({ thread: () => thread({ can_handoff: true }) });
    render(<RequestsWorkspace />);
    const sheet = await screen.findByRole('dialog', { name: 'Передача в снабжение' });
    expect(within(sheet).getByLabelText('Комментарий (необязательно)')).toBeInTheDocument();
  });

  it('черновики передачи (текст, срок, файлы) и сообщения переживают смену вкладок', async () => {
    window.history.replaceState(null, '', '/requests?request=7&tab=card');
    let handedOff = false;
    const calls = mockApi({
      thread: () => handedOff
        ? thread({ supply: { ...sent, assignee_name: null, claimed_at: null }, can_chat: true, can_change_due: true, messages: [handoffMessage] })
        : thread({ can_handoff: true }),
    });
    const user = userEvent.setup();
    render(<RequestsWorkspace />);
    const primary = await screen.findByRole('group', { name: 'Основное действие' });
    await user.click(await within(primary).findByRole('button', { name: 'Отправить в снабжение' }));
    let sheet = await screen.findByRole('dialog', { name: 'Передача в снабжение' });
    await user.type(within(sheet).getByLabelText('Комментарий (необязательно)'), 'Срочно, клиент ждёт');
    await user.click(within(sheet).getByRole('button', { name: 'Завтра до 12:00' }));
    await user.upload(within(sheet).getByLabelText('Прикрепить файлы'), new File(['x'], 'plate.png', { type: 'image/png' }));
    await user.click(within(sheet).getByRole('button', { name: 'Закрыть' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Передача в снабжение' })).not.toBeInTheDocument());

    nav.go('/requests?request=7&tab=chat');
    nav.go('/requests?request=7&tab=card');
    await user.click(await within(await screen.findByRole('group', { name: 'Основное действие' })).findByRole('button', { name: 'Отправить в снабжение' }));
    sheet = await screen.findByRole('dialog', { name: 'Передача в снабжение' });
    expect(within(sheet).getByLabelText('Комментарий (необязательно)')).toHaveValue('Срочно, клиент ждёт');
    expect(within(sheet).getByRole('button', { name: 'Завтра до 12:00' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(sheet).getByText('plate.png')).toBeInTheDocument();
    handedOff = true;
    await user.click(within(sheet).getByRole('button', { name: 'Отправить в снабжение' }));
    await waitFor(() => expect(calls.handoff).toHaveLength(1));
    expect(calls.handoff[0]).toContain('Срочно, клиент ждёт');
    // Файл jsdom приходит в Node без имени, поэтому проверяем само поле вложения.
    expect(calls.handoff[0]).toContain('name="files"');
    expect(calls.handoff[0]).toContain('name="due_at"');

    nav.go('/requests?request=7&tab=chat');
    const message = await screen.findByRole('textbox', { name: 'Сообщение' });
    await user.type(message, 'Черновик для снабжения');
    nav.go('/requests?request=7&tab=files');
    await screen.findByRole('button', { name: /Добавить файл/ });
    nav.go('/requests?request=7&tab=chat');
    expect(await screen.findByRole('textbox', { name: 'Сообщение' })).toHaveValue('Черновик для снабжения');
  });
});

describe('переписка снабженца', () => {
  it('после потери подтверждения сохраняет изменённый черновик ответа при обновлении карточки', async () => {
    viewport(false);
    auth.role = 'supplier';
    auth.userId = 9;
    let updated = false;
    const messages = [handoffMessage, answerMessage];
    server.use(
      http.get('/api/supply/7/messages', () => HttpResponse.json(thread({
        last_answer_id: updated ? 12 : null, can_answer: !updated,
        supply: { ...sent, answered_at: updated ? date : null }, messages: updated ? messages : [handoffMessage],
      }))),
      http.get('/api/supply/7/messages/operation', () => HttpResponse.json({ message_id: 12 })),
      http.post('/api/supply/7/answer', () => HttpResponse.error()),
    );
    const user = userEvent.setup();
    render(<RequestChat companyId="company" requestId={7} scope="supply" reload={() => {}} />);
    await user.click(await screen.findByRole('button', { name: 'Отправить ответ' }));
    const sheet = await screen.findByRole('dialog', { name: 'Ответ менеджеру' });
    const input = within(sheet).getByLabelText('Итоговый ответ');
    const submit = within(sheet).getByRole('button', { name: 'Отправить менеджеру' });
    await user.type(input, answerMessage.body);
    await user.click(submit);
    await within(sheet).findByRole('alert');
    await user.clear(input);
    await user.type(input, 'Отредактированный ответ');
    updated = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await within(sheet).findByText('Первая версия сохранена. Изменённый черновик остался в форме.')).toBeInTheDocument();
    expect(input).toHaveValue('Отредактированный ответ');
    expect(submit).toBeDisabled();
  });

  it('передаёт версию из открытого меню снятия назначения, даже если опрос уже показал новую', async () => {
    viewport(false);
    auth.role = 'admin';
    let assignment = 15;
    let reads = 0;
    const releases: unknown[] = [];
    server.use(
      http.get('/api/supply/7/messages', () => {
        reads += 1;
        return HttpResponse.json(thread({
          claim_event_id: assignment, can_release: true, can_answer: true, messages: [handoffMessage],
          supply: { ...sent, assignee_name: assignment === 15 ? 'Снабженец А' : 'Снабженец Б' },
        }));
      }),
      http.post('/api/supply/7/release', async ({ request }) => {
        releases.push(await request.json());
        return HttpResponse.json({ detail: 'Исполнитель заявки изменился.' }, { status: 409 });
      }),
    );
    const user = userEvent.setup();
    render(<RequestChat companyId="company" requestId={7} scope="supply" reload={() => {}} />);
    await user.click(await screen.findByRole('button', { name: 'Действия по заявке' }));
    const menu = await screen.findByRole('dialog', { name: 'Действия по заявке' });
    assignment = 23;
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    await user.click(within(menu).getByRole('button', { name: 'Снять с себя' }));
    expect(await within(menu).findByRole('alert')).toHaveTextContent('Исполнитель заявки изменился.');
    expect(releases).toEqual([{ expected_claim_event_id: 15 }]);
  });

  it('сверяет сохранённый ответ без вложения и открывает чистую форму для нового цикла', async () => {
    viewport(false);
    auth.role = 'supplier';
    auth.userId = 9;
    let answered = false;
    let lastAnswerId: number | null = null;
    const posts: string[] = [];
    server.use(
      http.get('/api/supply/7/messages', () => HttpResponse.json(thread({
        supply: { ...sent, answered_at: answered ? date : null }, can_answer: !answered, last_answer_id: lastAnswerId,
        messages: lastAnswerId ? [handoffMessage, { ...answerMessage, files: [] }] : [handoffMessage],
      }))),
      http.get('/api/supply/7/messages/operation', () => HttpResponse.json({ message_id: 12 })),
      http.post('/api/supply/7/answer', async ({ request }) => {
        posts.push(await request.text());
        answered = true;
        lastAnswerId = 12;
        return posts.length === 1 ? HttpResponse.error() : HttpResponse.json({ message_id: 13 });
      }),
    );
    const user = userEvent.setup();
    render(<RequestChat companyId="company" requestId={7} scope="supply" reload={() => {}} />);
    await user.click(await screen.findByRole('button', { name: 'Отправить ответ' }));
    let sheet = await screen.findByRole('dialog', { name: 'Ответ менеджеру' });
    await user.type(within(sheet).getByLabelText('Итоговый ответ'), answerMessage.body);
    await user.click(within(sheet).getByRole('button', { name: 'Отправить менеджеру' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Ответ менеджеру' })).not.toBeInTheDocument());
    expect(posts[0]).toContain('name="expected_answer_id"\r\n\r\n0');
    expect(posts[0]).not.toContain('name="files"');
    answered = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await user.click(await screen.findByRole('button', { name: 'Отправить ответ' }));
    sheet = await screen.findByRole('dialog', { name: 'Ответ менеджеру' });
    expect(within(sheet).getByLabelText('Итоговый ответ')).toHaveValue('');
    await user.type(within(sheet).getByLabelText('Итоговый ответ'), 'Новый ответ');
    await user.click(within(sheet).getByRole('button', { name: 'Отправить менеджеру' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toContain('name="expected_answer_id"\r\n\r\n12');
    expect(posts[1]).toContain('Новый ответ');
  });

  it('липкая «Взять в работу», затем «Отправить ответ»; «Снять с себя» в меню; заголовок «Переписка с менеджером»', async () => {
    viewport(false);
    auth.role = 'supplier';
    auth.userId = 9;
    let claimed = false;
    let released = 0;
    server.use(
      http.get('/api/supply/7/messages', () => HttpResponse.json(claimed
        ? thread({ supply: { ...sent, assignee_name: 'Борис Снабженцев' }, can_chat: true, can_answer: true, can_release: true, messages: [handoffMessage] })
        : thread({ supply: { ...sent, assignee_name: null, claimed_at: null }, can_claim: true, messages: [handoffMessage] }))),
      http.post('/api/supply/7/claim', () => {
        claimed = true;
        return HttpResponse.json({ ok: true });
      }),
      http.post('/api/supply/7/release', () => {
        released += 1;
        return HttpResponse.json({ supply: sent });
      }),
    );
    const user = userEvent.setup();
    render(<RequestChat companyId="company" requestId={7} scope="supply" reload={() => {}} />);
    expect(await screen.findByRole('heading', { name: 'Переписка с менеджером' })).toBeInTheDocument();
    const primary = await screen.findByRole('group', { name: 'Основное действие' });
    await user.click(within(primary).getByRole('button', { name: 'Взять в работу' }));
    const answer = await within(primary).findByRole('button', { name: 'Отправить ответ' });
    expect(screen.queryByRole('button', { name: /Подготовить/ })).not.toBeInTheDocument();
    await user.click(answer);
    const sheet = await screen.findByRole('dialog', { name: 'Ответ менеджеру' });
    expect(within(sheet).getByLabelText('Итоговый ответ')).toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Закрыть' }));
    await user.click(screen.getByRole('button', { name: 'Действия по заявке' }));
    const menu = await screen.findByRole('dialog', { name: 'Действия по заявке' });
    await user.click(within(menu).getByRole('button', { name: 'Снять с себя' }));
    await waitFor(() => expect(released).toBe(1));
  });
});

describe('страница сделки из заявки', () => {
  it.each([[true, 'documents=5'], [false, 'client=5']])('ведёт в карточку клиента CRM (legacy=%s)', async (legacy, param) => {
    auth.isLegacy = legacy;
    server.use(
      http.get('/api/requests/7/deal', () => HttpResponse.json({ deal: { id: 3, title: 'Фильтры ТО-500', stage: 'requested' }, canCreate: false })),
      http.get('/api/requests/7', () => HttpResponse.json({ request: base, events: [] })),
    );
    render(<RequestDealDestination requestId={7} scope="requests" />);
    const link = await screen.findByRole('link', { name: 'Карточка клиента' });
    expect(link.getAttribute('href')).toContain(`/crm?${param}`);
  });
});
