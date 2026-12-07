import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MobileCrmHome } from '@/components/crm/mobile/mobile-crm-home';
import { markObservedRequest } from '@/components/supply/supply-api';
import { fetchActionQueue, requestJsonWithInit } from '@/lib/api';

const companyId = '00000000000000000000000000000002';
const auth = vi.hoisted(() => ({
  value: { company: { role: 'observer' }, user: { id: 8 }, isObserver: true } as {
    company: { role: string }; user: { id: number }; isObserver: boolean;
  },
}));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId, ...auth.value }),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()), requestJsonWithInit: vi.fn(), fetchActionQueue: vi.fn(),
}));

const NOW = new Date('2026-12-04T12:00:00Z');
const hours = (value: number) => new Date(NOW.getTime() + value * 3_600_000).toISOString();
const target = (link: HTMLElement) => new URL(link.getAttribute('href')!, window.location.href).searchParams;

function attention() {
  return within(screen.getByRole('region', { name: 'Требуют внимания' }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.mocked(fetchActionQueue).mockResolvedValue({
    items: [], stuck_count: 0, responsibles: [], can_filter_responsible: false, generated_at: '2026-12-04T12:00:00',
    counts: { answer_no_offer: 1, offer_not_sent: 0, contact_due: 0, accepted_no_invoice: 0, contact_due_urgent: 0 },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(requestJsonWithInit).mockReset();
  vi.mocked(fetchActionQueue).mockReset();
});

describe('«Требуют внимания» у менеджера', () => {
  beforeEach(() => {
    auth.value = { company: { role: 'manager' }, user: { id: 5 }, isObserver: false };
    vi.mocked(requestJsonWithInit).mockResolvedValue({
      can_create: true,
      requests: [
        // Ответ готов и одновременно новое сообщение — одна строка «Ответ готов».
        { id: 4, title: 'Фильтры ТО-500', supply_status: 'answered', answer_unread: true, unread_count: 1, first_unread_message_id: 40 },
        // Ответ уже прочитан — заявка больше не требует внимания.
        { id: 5, title: 'Гусеничная цепь', supply_status: 'answered', answer_unread: false, unread_count: 0 },
        // Просрочено и есть непрочитанное — одна строка о просрочке.
        { id: 1, title: 'Гидромолот Delta', supply_status: 'pending', due_at: hours(-5), unread_count: 2 },
        { id: 3, title: 'Гидроцилиндр стрелы', supply_status: 'claimed', unread_count: 2, first_unread_message_id: 31 },
        { id: 2, title: 'Ковш 1,2 м³', supply_status: 'pending', due_at: hours(3), unread_count: 0 },
        // Срок больше суток и ничего нового — не событие.
        { id: 11, title: 'Редуктор хода', supply_status: 'pending', due_at: hours(30), unread_count: 0 },
        { id: 7, title: 'Насос Rexroth', supply_status: null, unread_count: 0 },
      ],
    });
  });

  it('загружает только свои заявки', async () => {
    render(<MobileCrmHome companyId={companyId} />);
    await attention().findAllByRole('link');
    const [path] = vi.mocked(requestJsonWithInit).mock.calls[0];
    expect(new URL(path, 'http://x').searchParams.get('mine')).toBe('true');
  });

  it('показывает блок «Требует действия» над лентой «Требуют внимания»', async () => {
    render(<MobileCrmHome companyId={companyId} />);
    const queue = await screen.findByRole('region', { name: 'Требует действия' });
    const attention = screen.getByRole('region', { name: 'Требуют внимания' });
    expect(queue.compareDocumentPosition(attention) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(fetchActionQueue).toHaveBeenCalledWith(companyId, expect.anything(), expect.anything());
  });

  it('даёт одну строку на заявку с самым срочным событием по порядку срочности', async () => {
    render(<MobileCrmHome companyId={companyId} />);
    const links = await attention().findAllByRole('link');
    expect(links.map((link) => target(link).get('request'))).toEqual(['1', '4', '3', '2']);
    expect(links[0]).toHaveAccessibleName(/Просрочено на 5 ч/);
    expect(links[1]).toHaveAccessibleName(/Ответ готов/);
    expect(links[2]).toHaveAccessibleName(/2 новых сообщения/);
    expect(links[3]).toHaveAccessibleName(/Осталось 3 ч/);
    expect(target(links[0]).get('tab')).toBe('card');
    expect(target(links[1]).get('message')).toBe('answer');
    expect(target(links[2]).get('message')).toBe('31');
    expect(target(links[3]).get('tab')).toBe('card');
    for (const link of links) expect(target(link).get('from')).toBe('crm');
    expect(attention().queryByRole('link', { name: /Гусеничная цепь/ })).toBeNull();
  });

  it('создаёт заявку плавающей кнопкой с возвратом на главную CRM', async () => {
    const { container } = render(<MobileCrmHome companyId={companyId} />);
    await attention().findAllByRole('link');
    const fab = screen.getByRole('link', { name: 'Новая заявка' });
    expect(fab).toHaveClass('crm-fab');
    expect(fab.closest('.crm-fab-footer')).not.toBeNull();
    expect(container.firstElementChild).toHaveClass('crm-home-shell');
    const params = target(fab);
    expect(new URL(fab.getAttribute('href')!, 'http://x').pathname).toBe('/requests');
    expect(params.get('new')).toBe('1');
    expect(params.get('from')).toBe('crm');
    expect(params.get('companyId')).toBe(companyId);
    expect(screen.queryByRole('link', { name: 'Создать заявку' })).toBeNull();
  });
});

it('у администратора загружает все заявки компании', async () => {
  auth.value = { company: { role: 'admin' }, user: { id: 1 }, isObserver: false };
  vi.mocked(requestJsonWithInit).mockResolvedValue({
    can_create: true,
    requests: [{ id: 12, title: 'Чужая заявка', supply_status: 'pending', due_at: hours(-1) }],
  });
  render(<MobileCrmHome companyId={companyId} />);
  await attention().findByRole('link', { name: /Чужая заявка/ });
  const [path] = vi.mocked(requestJsonWithInit).mock.calls[0];
  expect(new URL(path, 'http://x').searchParams.has('mine')).toBe(false);
});

it('у наблюдателя считает непрочитанное локально и даёт одну строку на заявку', async () => {
  auth.value = { company: { role: 'observer' }, user: { id: 8 }, isObserver: true };
  markObservedRequest(companyId, 8, 41, 1);
  vi.mocked(requestJsonWithInit).mockResolvedValue({
    can_create: false,
    requests: [{ id: 41, title: 'Поставка', personal_message_count: 2, first_unread_message_id: 7, supply_status: 'answered' }],
  });
  render(<MobileCrmHome companyId={companyId} />);
  const links = await attention().findAllByRole('link');
  expect(links).toHaveLength(1);
  expect(links[0]).toHaveAccessibleName(/Новое сообщение/);
  const params = target(links[0]);
  expect(params.get('message')).toBe('unread');
  expect(params.get('companyId')).toBe(companyId);
  expect(params.get('request')).toBe('41');
  expect(params.get('tab')).toBe('chat');
  expect(params.get('from')).toBe('crm');
  expect(screen.queryByRole('link', { name: 'Новая заявка' })).toBeNull();
});
