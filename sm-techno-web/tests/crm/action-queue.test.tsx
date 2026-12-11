import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActionQueuePanel } from '@/components/crm/action-queue/action-queue-panel';
import { DuePicker, noDue } from '@/components/supply/request-chat';
import {
  closeCommercialOffer, completeOfferCallback, fetchActionQueue, fetchCommercialOfferDetails, fetchOfferCallbackAssignees,
  markCommercialOfferSent, scheduleOfferCallback,
} from '@/lib/api';
import type { ActionItem, ActionQueue } from '@/lib/types';

const LEGACY = '00000000000000000000000000000001';
const SIRNICE = '00000000000000000000000000000002';
const nav = vi.hoisted(() => ({ search: '', path: '/crm/actions', replace: vi.fn(), push: vi.fn() }));
const auth = vi.hoisted(() => ({ companyId: '', role: 'manager' }));
vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: auth.companyId, company: { role: auth.role }, user: { id: 5 }, isObserver: auth.role === 'observer' }),
}));
vi.mock('@/components/requests/mobile-request-header', () => ({ useMobileRequestViewport: () => true }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  fetchActionQueue: vi.fn(),
  markCommercialOfferSent: vi.fn(),
  scheduleOfferCallback: vi.fn(),
  completeOfferCallback: vi.fn(),
  closeCommercialOffer: vi.fn(),
  fetchOfferCallbackAssignees: vi.fn(),
  fetchCommercialOfferDetails: vi.fn(),
}));

const NOW = new Date('2026-12-06T09:00:00Z');
const callback = (over: Record<string, unknown> = {}) => ({
  id: 9, offerId: 34, dueAt: '2026-12-06T07:00:00Z', assigneeId: 5, assigneeName: 'Менеджер', status: 'active' as const,
  result: '', updatedAt: '2026-12-05T10:00:00', history: [], ...over,
});
const item = (over: Partial<ActionItem> = {}): ActionItem => ({
  key: 'offer:34', bucket: 'offer_not_sent',
  request: { id: 12, number: 'SRN-0012' },
  offer: { id: 34, number: 'КП-20261205-101500', total_amount: 1000, stage: 'draft', first_sent_at: null },
  client: { id: 7, name: 'ООО Ромашка', source: 'local' },
  responsible: { user_id: 5, name: 'Менеджер' },
  due_at: null, overdue: false, urgent: true, since: '2026-12-06T07:00:00', callback: null,
  primary_action: 'mark_sent', can_write: true, ...over,
});
const queue = (items: ActionItem[], over: Partial<ActionQueue> = {}): ActionQueue => ({
  items,
  counts: { answer_no_offer: 0, offer_not_sent: 0, contact_due: 0, accepted_no_invoice: 0, contact_due_urgent: 0 },
  stuck_count: 0, responsibles: [], can_filter_responsible: false, generated_at: '2026-12-06T09:00:00', ...over,
});
const counted = (items: ActionItem[], over: Partial<ActionQueue> = {}) => {
  const counts = { answer_no_offer: 0, offer_not_sent: 0, contact_due: 0, accepted_no_invoice: 0, contact_due_urgent: 0 };
  for (const entry of items) counts[entry.bucket] += 1;
  counts.contact_due_urgent = items.filter((entry) => entry.bucket === 'contact_due' && entry.urgent).length;
  return queue(items, { counts, ...over });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  nav.search = '';
  nav.path = '/crm/actions';
  nav.replace.mockReset();
  nav.push.mockReset();
  auth.companyId = SIRNICE;
  auth.role = 'manager';
  vi.mocked(fetchActionQueue).mockResolvedValue(counted([]));
});

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(fetchActionQueue).mockReset();
  vi.mocked(markCommercialOfferSent).mockReset();
  vi.mocked(scheduleOfferCallback).mockReset();
  vi.mocked(completeOfferCallback).mockReset();
  vi.mocked(closeCommercialOffer).mockReset();
  vi.mocked(fetchCommercialOfferDetails).mockReset();
});

describe('главная CRM', () => {
  it('показывает первую задачу и следующие три, без плиток пустых категорий', async () => {
    nav.path = '/crm';
    nav.search = `companyId=${SIRNICE}`;
    const many = Array.from({ length: 7 }, (_, index) => item({ key: `offer:${index}`, offer: { ...item().offer!, id: index, number: `КП-${index}` } }));
    vi.mocked(fetchActionQueue).mockResolvedValue(counted(many));
    render(<ActionQueuePanel companyId={SIRNICE} />);
    const region = within(await screen.findByRole('region', { name: 'Требует действия' }));
    expect(await region.findAllByRole('article')).toHaveLength(3);
    expect(region.getByRole('button', { name: /Показать все · 7/ })).toBeInTheDocument();
    expect(region.queryByRole('list', { name: 'Группы действий' })).toBeNull();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(region.getByRole('button', { name: /Показать все/ }));
    expect(nav.push).toHaveBeenLastCalledWith(`/crm?companyId=${SIRNICE}&queue=all`);
  });

  it('при пустой очереди говорит, что делать нечего и оставляет фильтры доступными по кнопке', async () => {
    nav.path = '/crm';
    render(<ActionQueuePanel companyId={LEGACY} />);
    expect(await screen.findByText(/Очередь пуста/)).toBeInTheDocument();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole('button', { name: 'Фильтры' }));
    expect(screen.getByRole('group', { name: 'Тип задачи' })).toBeInTheDocument();
  });

  it('в раскрытом состоянии показывает все записи, которые вернул сервер', async () => {
    nav.path = '/crm';
    nav.search = `companyId=${SIRNICE}&queue=all`;
    const many = Array.from({ length: 205 }, (_, index) => item({ key: `offer:${index}`, offer: { ...item().offer!, id: index, number: `КП-${index}` } }));
    vi.mocked(fetchActionQueue).mockResolvedValue(counted(many));
    render(<ActionQueuePanel companyId={SIRNICE} />);
    expect(await screen.findAllByRole('article')).toHaveLength(205);
  });

  it('обозначает серверный предел категории, когда он достигнут', async () => {
    nav.path = '/crm';
    nav.search = `companyId=${SIRNICE}&queue=all&bucket=offer_not_sent`;
    const many = Array.from({ length: 200 }, (_, index) => item({ key: `offer:${index}`, offer: { ...item().offer!, id: index, number: `КП-${index}` } }));
    const response = counted(many);
    response.counts.offer_not_sent = 201;
    vi.mocked(fetchActionQueue).mockResolvedValue(response);
    render(<ActionQueuePanel companyId={SIRNICE} />);
    expect(await screen.findAllByRole('article')).toHaveLength(200);
    expect(screen.getByText('Показаны первые 200 задач в категориях: КП готово, не отправлено.')).toBeInTheDocument();
  });

  it('при ошибке показывает «Повторить» и перезагружает', async () => {
    vi.mocked(fetchActionQueue).mockRejectedValueOnce(new Error('Сервер недоступен'));
    nav.path = '/crm';
    render(<ActionQueuePanel companyId={LEGACY} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Сервер недоступен');
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() => expect(fetchActionQueue).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

describe('фильтры очереди на главной CRM', () => {
  it('читает группу, ответственного и «застрявшее» из адреса', async () => {
    nav.path = '/crm';
    nav.search = `queue=all&bucket=contact_due&responsible=6&stuck=1&companyId=${SIRNICE}`;
    auth.role = 'admin';
    vi.mocked(fetchActionQueue).mockResolvedValue(counted([
      item({ key: 'offer:1', bucket: 'contact_due', primary_action: 'schedule_callback', offer: { ...item().offer!, id: 1, number: 'КП-1', stage: 'sent' } }),
      item({ key: 'offer:2' }),
    ], { can_filter_responsible: true, responsibles: [{ user_id: 5, name: 'Менеджер' }, { user_id: 6, name: 'Второй' }] }));
    render(<ActionQueuePanel companyId={SIRNICE} />);
    expect(await screen.findAllByRole('article')).toHaveLength(1);
    expect(vi.mocked(fetchActionQueue).mock.calls[0][1]).toEqual({ bucket: undefined, responsibleId: 6, onlyStuck: true });
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'Фильтры' }));
    expect(screen.getByRole('button', { name: /Отправлено, пора связаться/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('combobox', { name: 'Ответственный' })).toHaveValue('6');
  });

  it('пишет фильтры в адрес, сохраняя компанию', async () => {
    nav.path = '/crm';
    nav.search = `companyId=${SIRNICE}&queue=all`;
    auth.role = 'admin';
    vi.mocked(fetchActionQueue).mockResolvedValue(counted([item()], { can_filter_responsible: true, responsibles: [{ user_id: 5, name: 'Менеджер' }] }));
    render(<ActionQueuePanel companyId={SIRNICE} />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByRole('button', { name: 'Фильтры' }));
    await user.click(await screen.findByRole('button', { name: /КП готово, не отправлено/ }));
    expect(nav.replace).toHaveBeenLastCalledWith(`/crm?companyId=${SIRNICE}&queue=all&bucket=offer_not_sent`);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Ответственный' }), '5');
    expect(nav.replace).toHaveBeenLastCalledWith(`/crm?companyId=${SIRNICE}&queue=all&responsible=5`);
    await user.click(screen.getByRole('button', { name: /Только просроченные/ }));
    expect(nav.replace).toHaveBeenLastCalledWith(`/crm?companyId=${SIRNICE}&queue=all&stuck=1`);
  });

  it('у менеджера нет фильтра по ответственному', async () => {
    vi.mocked(fetchActionQueue).mockResolvedValue(counted([item()]));
    nav.path = '/crm';
    nav.search = 'queue=all';
    render(<ActionQueuePanel companyId={SIRNICE} />);
    await screen.findAllByRole('article');
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'Фильтры' }));
    expect(screen.queryByRole('combobox', { name: 'Ответственный' })).toBeNull();
  });

  it('у наблюдателя карточки без кнопок действий, но со ссылкой в запись', async () => {
    auth.role = 'observer';
    vi.mocked(fetchActionQueue).mockResolvedValue(counted([item({ can_write: false })], { can_filter_responsible: true }));
    nav.path = '/crm';
    nav.search = 'queue=all';
    render(<ActionQueuePanel companyId={SIRNICE} />);
    const card = within(await screen.findByRole('article'));
    expect(card.queryByRole('button')).toBeNull();
    expect(card.getByRole('link', { name: /КП-20261205-101500/ })).toHaveAttribute('href', `/commercial-offers/34?from=crm&companyId=${SIRNICE}`);
  });
});

describe('карточка очереди', () => {
  async function open(entry: ActionItem, companyId = SIRNICE) {
    auth.companyId = companyId;
    nav.path = '/crm';
    nav.search = 'queue=all';
    vi.mocked(fetchActionQueue).mockResolvedValue(counted([entry]));
    render(<ActionQueuePanel companyId={companyId} />);
    return within(await screen.findByRole('article'));
  }

  it('показывает группу, номера, клиента, ответственного, давность и «Дата не назначена»', async () => {
    const card = await open(item({ bucket: 'contact_due', primary_action: 'schedule_callback', since: '2026-12-03T09:00:00',
      offer: { ...item().offer!, stage: 'sent' } }));
    expect(card.getAllByText('Отправлено, пора связаться').length).toBeGreaterThan(0);
    expect(card.getByText('Заявка SRN-0012 · КП КП-20261205-101500')).toBeInTheDocument();
    expect(card.getByText('ООО Ромашка')).toBeInTheDocument();
    expect(card.getByText(/Отвечает: Менеджер · отправлено 3 дн назад/)).toBeInTheDocument();
    expect(card.getByText('Дата не назначена')).toBeInTheDocument();
  });

  it('просроченный перезвон показан тоном «просрочено» по московскому времени', async () => {
    const card = await open(item({ bucket: 'contact_due', primary_action: 'callback', due_at: '2026-12-06T07:00:00Z', overdue: true,
      callback: callback(), offer: { ...item().offer!, stage: 'sent' } }));
    expect(card.getByText('Просрочено · 06.12 10:00').closest('[data-due]')).toHaveAttribute('data-due', 'overdue');
    expect(card.getByRole('button', { name: 'Перезвон' })).toBeInTheDocument();
  });

  it('основное действие следует состоянию', async () => {
    const card = await open(item({ bucket: 'answer_no_offer', offer: null, primary_action: 'create_offer', key: 'request:12' }), LEGACY);
    expect(card.getByRole('link', { name: 'Создать КП' })).toHaveAttribute('href', '/commercial-offers/new?request=12');
    expect(card.getByRole('link', { name: /Заявка SRN-0012/ })).toHaveAttribute('href', '/requests?request=12&from=crm');
    expect(card.queryByRole('button', { name: 'Закрыть КП' })).toBeNull();
  });

  it('у SIRNICE ссылки в заявку, КП и проверку несут компанию', async () => {
    const card = await open(item({ bucket: 'answer_no_offer', offer: null, primary_action: 'create_offer', key: 'request:12' }));
    expect(card.getByRole('link', { name: 'Создать КП' })).toHaveAttribute('href', `/commercial-offers/new?request=12&companyId=${SIRNICE}`);
    expect(card.getByRole('link', { name: /Заявка SRN-0012/ })).toHaveAttribute('href', `/requests?request=12&from=crm&companyId=${SIRNICE}`);
  });

  it('согласованное КП ведёт на проверку перед счётом', async () => {
    const card = await open(item({ bucket: 'accepted_no_invoice', primary_action: 'check_invoice', offer: { ...item().offer!, stage: 'accepted' } }));
    expect(card.getByRole('link', { name: 'Проверить перед счётом' })).toHaveAttribute('href', `/commercial-offers/34?check=1&from=crm&companyId=${SIRNICE}`);
  });

  it('отметка отправки: двойное нажатие шлёт один запрос, затем очередь перезагружается', async () => {
    let finish: (value: unknown) => void = () => {};
    vi.mocked(markCommercialOfferSent).mockReturnValue(new Promise((resolve) => { finish = resolve; }) as never);
    const card = await open(item());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(card.getByRole('button', { name: 'Отметить отправку' }));
    await user.type(screen.getByRole('textbox', { name: /Кому/ }), 'Иван');
    const submit = screen.getByRole('button', { name: 'Отметить отправленным' });
    await user.dblClick(submit);
    expect(markCommercialOfferSent).toHaveBeenCalledTimes(1);
    expect(markCommercialOfferSent).toHaveBeenCalledWith(34, { sentTo: 'Иван', notes: '' }, SIRNICE);
    expect(screen.getByRole('button', { name: 'Сохраняем…' })).toBeDisabled();
    finish({});
    await waitFor(() => expect(fetchActionQueue).toHaveBeenCalledTimes(2));
  });

  it('перезвон: ключ операции стабилен при повторе после ошибки, время уходит как МСК→UTC', async () => {
    vi.mocked(scheduleOfferCallback).mockRejectedValueOnce(new Error('Обрыв связи')).mockResolvedValueOnce({ callback: callback() });
    const card = await open(item({ bucket: 'contact_due', primary_action: 'schedule_callback', offer: { ...item().offer!, stage: 'sent' } }));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(card.getByRole('button', { name: 'Назначить перезвон' }));
    await user.click(screen.getByRole('button', { name: 'Завтра утром' }));
    await user.click(screen.getByRole('button', { name: 'Назначить перезвон' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Обрыв связи');
    await user.click(screen.getByRole('button', { name: 'Назначить перезвон' }));
    await waitFor(() => expect(scheduleOfferCallback).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(scheduleOfferCallback).mock.calls;
    expect(first[1].operationKey).toBe(second[1].operationKey);
    expect(first[1].operationKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(first[1].dueAt).toBe('2026-12-07T06:00:00.000Z');
    expect(first[1]).not.toHaveProperty('assigneeId');
  });

  it('администратор выбирает исполнителя перезвона из тех, кто видит КП', async () => {
    auth.role = 'admin';
    vi.mocked(scheduleOfferCallback).mockResolvedValue({ callback: callback() });
    vi.mocked(fetchOfferCallbackAssignees).mockResolvedValue({ assignees: [{ user_id: 6, name: 'Видит КП' }] });
    vi.mocked(fetchActionQueue).mockResolvedValue(counted(
      [item({ bucket: 'contact_due', primary_action: 'schedule_callback', offer: { ...item().offer!, stage: 'sent' } })],
      { can_filter_responsible: true, responsibles: [{ user_id: 5, name: 'Менеджер' }, { user_id: 6, name: 'Второй' }] },
    ));
    nav.path = '/crm';
    nav.search = 'queue=all';
    render(<ActionQueuePanel companyId={SIRNICE} />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByRole('button', { name: 'Назначить перезвон' }));
    await user.click(screen.getByRole('button', { name: 'Завтра после обеда' }));
    const picker = screen.getByRole('combobox', { name: 'Исполнитель' });
    await within(picker).findByRole('option', { name: 'Видит КП' });
    // Список — из GET …/callback-assignees, а не из ответственных очереди.
    expect(within(picker).queryByRole('option', { name: 'Второй' })).toBeNull();
    expect(fetchOfferCallbackAssignees).toHaveBeenCalledWith(34, SIRNICE);
    await user.selectOptions(picker, '6');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Назначить перезвон' }));
    await waitFor(() => expect(scheduleOfferCallback).toHaveBeenCalled());
    expect(vi.mocked(scheduleOfferCallback).mock.calls[0][1].assigneeId).toBe(6);
  });

  it('у менеджера списка исполнителей нет и он не запрашивается', async () => {
    const card = await open(item({ bucket: 'contact_due', primary_action: 'schedule_callback', offer: { ...item().offer!, stage: 'sent' } }));
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(card.getByRole('button', { name: 'Назначить перезвон' }));
    expect(screen.queryByRole('combobox', { name: 'Исполнитель' })).toBeNull();
    expect(fetchOfferCallbackAssignees).not.toHaveBeenCalled();
  });

  it('исполнитель перезвона, не автор КП, видит «Перезвон», но не закрытие', async () => {
    const card = await open(item({ bucket: 'contact_due', primary_action: 'callback', due_at: '2026-12-06T07:00:00Z', overdue: true,
      callback: callback({ assigneeId: 5 }), can_write: false, offer: { ...item().offer!, stage: 'sent' } }));
    expect(card.getByRole('button', { name: 'Перезвон' })).toBeInTheDocument();
    expect(card.queryByRole('button', { name: 'Закрыть КП' })).toBeNull();
  });

  it('чужой перезвон без права записи не даёт действий', async () => {
    const card = await open(item({ bucket: 'contact_due', primary_action: 'callback', due_at: '2026-12-06T07:00:00Z', overdue: true,
      callback: callback({ assigneeId: 6 }), can_write: false, offer: { ...item().offer!, stage: 'sent' } }));
    expect(card.queryByRole('button')).toBeNull();
  });

  it('согласованное КП можно закрыть из очереди', async () => {
    const card = await open(item({ bucket: 'accepted_no_invoice', primary_action: 'check_invoice', offer: { ...item().offer!, stage: 'accepted' } }));
    expect(card.getByRole('button', { name: 'Закрыть КП' })).toBeInTheDocument();
  });

  it('на телефоне широкое только основное действие, «Скачать Excel» и «Закрыть КП» компактные', async () => {
    const card = await open(item());
    expect(card.getByRole('button', { name: 'Отметить отправку' }).className).toMatch(/\bflex-1\b/);
    for (const name of ['Скачать Excel', 'Закрыть КП']) {
      const button = card.getByRole('button', { name });
      expect(button.className).not.toMatch(/\b(w-full|flex-1)\b/);
      expect(button.className).toMatch(/\bmin-h-11\b/);
      expect(button.className).toMatch(/\bmin-w-11\b/);
    }
  });

  it('завершение перезвона требует результат и шлёт версию записи', async () => {
    vi.mocked(completeOfferCallback).mockResolvedValue({ callback: callback({ status: 'completed' }) });
    const card = await open(item({ bucket: 'contact_due', primary_action: 'callback', due_at: '2026-12-06T07:00:00Z', overdue: true,
      callback: callback(), offer: { ...item().offer!, stage: 'sent' } }));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(card.getByRole('button', { name: 'Перезвон' }));
    expect(screen.getByRole('button', { name: 'Выполнено' })).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: 'Результат звонка' }), 'Ждёт счёт');
    await user.click(screen.getByRole('button', { name: 'Выполнено' }));
    await waitFor(() => expect(completeOfferCallback).toHaveBeenCalledWith(34, { result: 'Ждёт счёт', expectedUpdatedAt: '2026-12-05T10:00:00' }, SIRNICE));
  });

  it('закрытие КП требует причину и шлёт её с комментарием', async () => {
    vi.mocked(closeCommercialOffer).mockResolvedValue({} as never);
    const card = await open(item());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(card.getByRole('button', { name: 'Закрыть КП' }));
    const submit = within(screen.getByRole('dialog')).getByRole('button', { name: 'Закрыть КП' });
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Цена' }));
    await user.type(screen.getByRole('textbox', { name: /Комментарий/ }), 'Дорого');
    await user.click(submit);
    await waitFor(() => expect(closeCommercialOffer).toHaveBeenCalledWith(34, { reason: 'price', note: 'Дорого' }, SIRNICE));
  });
});

describe('срок при передаче в снабжение', () => {
  it('по умолчанию выбрано «Без срока», срок не подставляется', () => {
    render(<DuePicker optional legend="Срок ответа" value={noDue} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'Без срока' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText(/Ответить до/)).toBeNull();
  });
});

describe('числа очереди без «Фильтров»', () => {
  it('на кнопках групп видны числа, «Все» и честный фильтр просроченных', async () => {
    nav.path = '/crm';
    const entries = [
      item({ key: 'offer:1' }), item({ key: 'offer:2' }),
      item({ key: 'offer:3', bucket: 'contact_due', primary_action: 'callback', overdue: true, due_at: '2026-12-06T07:00:00Z',
        callback: callback(), offer: { ...item().offer!, id: 3, stage: 'sent' } }),
    ];
    vi.mocked(fetchActionQueue).mockResolvedValue(counted(entries, { stuck_count: 1 }));
    render(<ActionQueuePanel companyId={SIRNICE} />);
    await screen.findAllByRole('article');
    // Панель «Фильтры» закрыта, а числа уже на месте.
    expect(screen.getByRole('button', { name: 'Все · 3' })).toBeInTheDocument();
    const unsent = screen.getByRole('button', { name: 'КП готово, не отправлено · 2' });
    expect(within(unsent).getByText('Не отправлено · 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Отправлено, пора связаться · 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ответ есть, КП нет · 0' })).toBeInTheDocument();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'Фильтры' }));
    expect(screen.getByRole('button', { name: 'Только просроченные · 1' })).toBeInTheDocument();
    expect(screen.queryByText(/без шага/)).toBeNull();
  });
});

describe('связь очереди и КП', () => {
  it('ссылки в КП несут from=crm, ссылка в заявку остаётся прежней', async () => {
    auth.companyId = LEGACY;
    nav.path = '/crm';
    nav.search = 'queue=all';
    vi.mocked(fetchActionQueue).mockResolvedValue(counted([item()]));
    render(<ActionQueuePanel companyId={LEGACY} />);
    const card = within(await screen.findByRole('article'));
    expect(card.getByRole('link', { name: /КП КП-20261205-101500/ })).toHaveAttribute('href', '/commercial-offers/34?from=crm');
  });
});

describe('шаги после действий по КП', () => {
  const sent = () => item({ bucket: 'contact_due', primary_action: 'callback', due_at: '2026-12-06T07:00:00Z', overdue: true,
    callback: callback(), offer: { ...item().offer!, stage: 'sent' } });

  async function open(entry: ActionItem) {
    nav.path = '/crm';
    nav.search = 'queue=all';
    vi.mocked(fetchActionQueue).mockResolvedValue(counted([entry]));
    render(<ActionQueuePanel companyId={SIRNICE} />);
    return within(await screen.findByRole('article'));
  }

  it('отметка отправки сразу ставит перезвон по пресету, ключ операции передаётся', async () => {
    vi.mocked(markCommercialOfferSent).mockResolvedValue({} as never);
    vi.mocked(scheduleOfferCallback).mockResolvedValue({ callback: callback() });
    const card = await open(item());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(card.getByRole('button', { name: 'Отметить отправку' }));
    await user.click(screen.getByRole('button', { name: 'Через 1 час' }));
    await user.click(screen.getByRole('button', { name: 'Отметить отправленным' }));
    await waitFor(() => expect(scheduleOfferCallback).toHaveBeenCalledTimes(1));
    expect(markCommercialOfferSent).toHaveBeenCalledTimes(1);
    expect(vi.mocked(scheduleOfferCallback).mock.calls[0][0]).toBe(34);
    expect(vi.mocked(scheduleOfferCallback).mock.calls[0][1].dueAt).toBe('2026-12-06T10:00:00.000Z');
    expect(vi.mocked(scheduleOfferCallback).mock.calls[0][1].operationKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    await waitFor(() => expect(fetchActionQueue).toHaveBeenCalledTimes(2));
  });

  it('без выбранного времени перезвон не назначается', async () => {
    vi.mocked(markCommercialOfferSent).mockResolvedValue({} as never);
    const card = await open(item());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(card.getByRole('button', { name: 'Отметить отправку' }));
    await user.click(screen.getByRole('button', { name: 'Отметить отправленным' }));
    await waitFor(() => expect(markCommercialOfferSent).toHaveBeenCalledTimes(1));
    expect(scheduleOfferCallback).not.toHaveBeenCalled();
  });

  it('если перезвон не назначился, КП остаётся отправленным и повтор шлёт только перезвон', async () => {
    vi.mocked(markCommercialOfferSent).mockResolvedValue({} as never);
    vi.mocked(scheduleOfferCallback).mockRejectedValueOnce(new Error('Обрыв связи')).mockResolvedValueOnce({ callback: callback() });
    const card = await open(item());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(card.getByRole('button', { name: 'Отметить отправку' }));
    await user.click(screen.getByRole('button', { name: 'Через 1 час' }));
    await user.click(screen.getByRole('button', { name: 'Отметить отправленным' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('КП отмечено отправленным, но перезвон не назначен: Обрыв связи');
    await waitFor(() => expect(fetchActionQueue).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole('button', { name: 'Назначить перезвон' }));
    await waitFor(() => expect(scheduleOfferCallback).toHaveBeenCalledTimes(2));
    expect(markCommercialOfferSent).toHaveBeenCalledTimes(1);
    const [first, second] = vi.mocked(scheduleOfferCallback).mock.calls;
    expect(first[1].operationKey).toBe(second[1].operationKey);
  });

  it('после «Выполнено» предлагаются три действия, «Клиент согласился» открывает строки КП', async () => {
    vi.mocked(completeOfferCallback).mockResolvedValue({ callback: callback({ status: 'completed' }) });
    vi.mocked(fetchCommercialOfferDetails).mockResolvedValue({
      offer: {} as never,
      lines: [{ id: 1, offerId: 34, rowNo: 1, itemId: null, article: 'A-1', name: 'Задвижка', brand: '', qty: 2, priceVat: 100,
        amountVat: 200, deliveryTime: '', note: '', warehouseId: null, warehouseName: '' }],
    });
    const card = await open(sent());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(card.getByRole('button', { name: 'Перезвон' }));
    await user.type(screen.getByRole('textbox', { name: 'Результат звонка' }), 'Клиент думает');
    await user.click(screen.getByRole('button', { name: 'Выполнено' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Что дальше/ }));
    expect(dialog.getByRole('button', { name: 'Поставить следующий перезвон' })).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Закрыть КП' })).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Клиент согласился' }));
    const accept = within(await screen.findByRole('dialog', { name: 'Клиент согласился' }));
    expect(await accept.findByRole('checkbox', { name: /Задвижка/ })).toBeChecked();
    expect(fetchCommercialOfferDetails).toHaveBeenCalledWith(34);
  });

  it('«Поставить следующий перезвон» открывает пресеты с новым перезвоном, а не переносом выполненного', async () => {
    vi.mocked(completeOfferCallback).mockResolvedValue({ callback: callback({ status: 'completed' }) });
    vi.mocked(scheduleOfferCallback).mockResolvedValue({ callback: callback({ id: 10 }) });
    const card = await open(sent());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(card.getByRole('button', { name: 'Перезвон' }));
    await user.type(screen.getByRole('textbox', { name: 'Результат звонка' }), 'Позвонить позже');
    await user.click(screen.getByRole('button', { name: 'Выполнено' }));
    await user.click(await screen.findByRole('button', { name: 'Поставить следующий перезвон' }));
    expect(screen.getByRole('dialog', { name: 'Назначить перезвон' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Завтра утром' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Назначить перезвон' }));
    await waitFor(() => expect(scheduleOfferCallback).toHaveBeenCalledTimes(1));
  });

  it('в карточке «пора связаться» есть «Клиент согласился»', async () => {
    vi.mocked(fetchCommercialOfferDetails).mockResolvedValue({ offer: {} as never, lines: [] });
    const card = await open(sent());
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(card.getByRole('button', { name: 'Клиент согласился' }));
    expect(await screen.findByRole('dialog', { name: 'Клиент согласился' })).toBeInTheDocument();
    expect(fetchCommercialOfferDetails).toHaveBeenCalledWith(34);
  });

  it('«Выиграно / счёт выставлен» есть только у согласованного КП и уходит причиной won', async () => {
    vi.mocked(closeCommercialOffer).mockResolvedValue({} as never);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const draft = await open(item());
    await user.click(draft.getByRole('button', { name: 'Закрыть КП' }));
    expect(screen.queryByRole('button', { name: 'Выиграно / счёт выставлен' })).toBeNull();
  });

  it('у согласованного КП причина «Выиграно» доступна', async () => {
    vi.mocked(closeCommercialOffer).mockResolvedValue({} as never);
    const accepted = await open(item({ bucket: 'accepted_no_invoice', primary_action: 'check_invoice', offer: { ...item().offer!, stage: 'accepted' } }));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(accepted.getByRole('button', { name: 'Закрыть КП' }));
    await user.click(screen.getByRole('button', { name: 'Выиграно / счёт выставлен' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Закрыть КП' }));
    await waitFor(() => expect(closeCommercialOffer).toHaveBeenCalledWith(34, { reason: 'won', note: '' }, SIRNICE));
  });
});
