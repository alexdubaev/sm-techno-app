import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RequestLine } from '@/components/requests/request-lines-api';
import { RequestChat } from '@/components/supply/request-chat';
import { clearRequestDrafts } from '@/components/supply/request-drafts';
import { buildLineQuotes, quotesSignature, SupplyLineQuotes, type QuotesDraft } from '@/components/supply/supply-line-quotes';
import { setActiveCompanyId } from '@/lib/company-context';
import { server } from '../auth/server';

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: 'company', user: { id: 9 }, company: { id: 'company', role: 'supplier' } }),
}));

const date = '2026-12-03T08:15:00';
const line = (patch: Partial<RequestLine> = {}): RequestLine => ({
  id: 1, position: 1, source: 'stock', item_id: 11, article: 'ТО-500', name: 'Фильтр масляный', brand: 'Mann', unit_name: 'шт',
  qty: 2, warehouse_id: null, warehouse_name: '', stock_qty_snapshot: null, sale_price_vat: null, price_source: null,
  needs_supply: true, note: '', supply_purchase_price_vat: null, supply_delivery_time: '', supply_note: '', created_at: date, updated_at: date, ...patch,
});

describe('цены снабжения по строкам: сбор тела line_quotes', () => {
  const lines = [line(), line({ id: 2, name: 'Прокладка' })];

  it('берёт только заполненные строки, цену разбирает с запятой, пустую цену отдаёт как null', () => {
    const quotes: QuotesDraft = {
      1: { price: '1 250,5', time: ' 3 дня ', note: '' },
      2: { price: '', time: '', note: 'под заказ' },
    };
    expect(buildLineQuotes(lines, quotes)).toEqual({ quotes: [
      { line_id: 1, purchase_price_vat: 1250.5, delivery_time: '3 дня', note: '' },
      { line_id: 2, purchase_price_vat: null, delivery_time: '', note: 'под заказ' },
    ] });
    expect(buildLineQuotes(lines, { 1: { price: '', time: '', note: '' } })).toEqual({ quotes: [] });
  });

  it('без позиций цена по заявке уходит с line_id = null', () => {
    expect(buildLineQuotes([], { order: { price: '900', time: '', note: '' } })).toEqual({
      quotes: [{ line_id: null, purchase_price_vat: 900, delivery_time: '', note: '' }],
    });
  });

  it('отрицательная или нечисловая цена — ошибка, не отправка', () => {
    expect('error' in buildLineQuotes(lines, { 1: { price: '-5', time: '', note: '' } })).toBe(true);
    expect('error' in buildLineQuotes(lines, { 1: { price: 'дорого', time: '', note: '' } })).toBe(true);
  });

  it('подпись попытки меняется только вместе с заполненными данными', () => {
    expect(quotesSignature(undefined)).toBe('');
    expect(quotesSignature({ 1: { price: '', time: '', note: '' } })).toBe('');
    expect(quotesSignature({ 1: { price: '5', time: '', note: '' } })).not.toBe(quotesSignature({ 1: { price: '6', time: '', note: '' } }));
  });

  it('форма показывает поля по каждой строке или одну «Цена по заявке»', async () => {
    const onChange = vi.fn();
    const { rerender } = render(<SupplyLineQuotes lines={lines} value={{}} onChange={onChange} />);
    const group = screen.getByRole('group', { name: 'Цена: Фильтр масляный' });
    await userEvent.setup().type(within(group).getByRole('textbox', { name: /Закупочная цена с НДС/ }), '5');
    expect(onChange).toHaveBeenCalledWith({ 1: { price: '5', time: '', note: '' } });
    rerender(<SupplyLineQuotes lines={[]} value={{}} onChange={onChange} />);
    expect(screen.getByRole('group', { name: 'Цена: Цена по заявке (закупка, с НДС)' })).toBeInTheDocument();
  });
});

const linesLoaded = { count: 0 };

function mockSupply(lines: RequestLine[], lineCount = lines.length) {
  const answers: string[] = [];
  linesLoaded.count = 0;
  server.use(
    http.get('/api/supply/7/messages', () => HttpResponse.json({
      messages: [], before: null, personal_message_count: null,
      supply: { sent_at: date, due_at: null, assignee_name: 'Борис', claimed_at: date, answered_at: null },
      can_handoff: false, can_chat: true, can_claim: false, can_answer: true, can_read_mark: false, can_release: false, last_answer_id: null,
    })),
    http.get('/api/requests/7/lines', () => {
      linesLoaded.count += 1;
      return HttpResponse.json({ lines, can_edit: false, line_count: lineCount });
    }),
    http.post('/api/supply/7/answer', async ({ request }) => {
      answers.push(await request.text());
      return HttpResponse.json({ message_id: 50 });
    }),
  );
  return answers;
}

async function openAnswer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Отправить ответ' }));
  return screen.findByRole('dialog', { name: 'Ответ менеджеру' });
}

describe('ответ снабженца с ценами', () => {
  beforeEach(() => {
    setActiveCompanyId('company');
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearRequestDrafts();
  });

  it('отправляет ответ только с ценой по строке, без текста и файла', async () => {
    const answers = mockSupply([line(), line({ id: 2, name: 'Прокладка' })]);
    render(<RequestChat companyId="company" requestId={7} scope="supply" reload={() => undefined} />);
    const user = userEvent.setup();
    const dialog = await openAnswer(user);
    const group = await within(dialog).findByRole('group', { name: 'Цена: Прокладка' });
    await user.type(within(group).getByRole('textbox', { name: /Закупочная цена с НДС/ }), '800,5');
    await user.type(within(group).getByRole('textbox', { name: /Срок/ }), '3 дня');
    await user.click(within(dialog).getByRole('button', { name: 'Отправить менеджеру' }));
    await waitFor(() => expect(answers).toHaveLength(1));
    const body = answers[0];
    expect(body).toContain('name="line_quotes"');
    expect(body).toContain(JSON.stringify([{ line_id: 2, purchase_price_vat: 800.5, delivery_time: '3 дня', note: '' }]));
    expect(body).not.toContain('name="files"');
  });

  it('без позиций отправляет одну цену по заявке (line_id = null)', async () => {
    const answers = mockSupply([]);
    render(<RequestChat companyId="company" requestId={7} scope="supply" reload={() => undefined} />);
    const user = userEvent.setup();
    const dialog = await openAnswer(user);
    await user.type(await within(dialog).findByRole('textbox', { name: /Закупочная цена с НДС: заявке/ }), '15000');
    await user.click(within(dialog).getByRole('button', { name: 'Отправить менеджеру' }));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).toContain(JSON.stringify([{ line_id: null, purchase_price_vat: 15000, delivery_time: '', note: '' }]));
  });

  it('позиции есть, но ни одна не запрошена — блока цен нет, «Цены по заявке» нет, ответ текстом проходит', async () => {
    // Снабженцу сервер отдаёт только отмеченные строки: пустой список при line_count = 2.
    const answers = mockSupply([], 2);
    render(<RequestChat companyId="company" requestId={7} scope="supply" reload={() => undefined} />);
    const user = userEvent.setup();
    const dialog = await openAnswer(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Итоговый ответ' }), 'Цены в файле не нужны');
    await waitFor(() => expect(linesLoaded.count).toBeGreaterThan(0));
    await waitFor(() => expect(within(dialog).queryByRole('group', { name: 'Цены и сроки' })).toBeNull());
    expect(within(dialog).queryByRole('textbox', { name: /Закупочная цена с НДС: заявке/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Отправить менеджеру' }));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).not.toContain('name="line_quotes"');
  });

  it('пустой ответ по-прежнему не уходит; неверная цена показывает ошибку', async () => {
    const answers = mockSupply([line()]);
    render(<RequestChat companyId="company" requestId={7} scope="supply" reload={() => undefined} />);
    const user = userEvent.setup();
    const dialog = await openAnswer(user);
    await within(dialog).findByRole('group', { name: 'Цена: Фильтр масляный' });
    await user.click(within(dialog).getByRole('button', { name: 'Отправить менеджеру' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Добавьте текст, файл или цену.');
    await user.type(within(dialog).getByRole('textbox', { name: /Закупочная цена с НДС/ }), 'дорого');
    await user.click(within(dialog).getByRole('button', { name: 'Отправить менеджеру' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Закупочная цена — число не меньше нуля.');
    expect(answers).toEqual([]);
  });
});
