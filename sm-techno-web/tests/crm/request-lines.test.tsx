import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestLinesPanel } from '@/components/requests/request-lines';
import type { RequestLine } from '@/components/requests/request-lines-api';
import { server } from '../auth/server';

const date = '2026-12-03T08:15:00';
const line = (patch: Partial<RequestLine> = {}): RequestLine => ({
  id: 1, position: 1, source: 'stock', item_id: 11, article: 'ТО-500', name: 'Фильтр масляный', brand: 'Mann', unit_name: 'шт',
  qty: 2, warehouse_id: 3, warehouse_name: 'Основной', stock_qty_snapshot: 5, sale_price_vat: 1200, price_source: 'warehouse',
  needs_supply: false, note: '', supply_purchase_price_vat: null, supply_delivery_time: '', supply_note: '',
  created_at: date, updated_at: date, ...patch,
});

function mockLines(lines: RequestLine[], canEdit = true) {
  const calls: { patch: unknown[]; deleted: string[]; gets: number } = { patch: [], deleted: [], gets: 0 };
  server.use(
    http.get('/api/requests/7/lines', () => {
      calls.gets += 1;
      return HttpResponse.json({ lines, can_edit: canEdit });
    }),
    http.patch('/api/requests/7/lines/:id', async ({ request, params }) => {
      calls.patch.push({ id: params.id, ...(await request.json() as object) });
      return HttpResponse.json({ line: lines[0] });
    }),
    http.delete('/api/requests/7/lines/:id', ({ params }) => {
      calls.deleted.push(String(params.id));
      return HttpResponse.json({ ok: true });
    }),
  );
  return calls;
}

beforeEach(() => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => vi.restoreAllMocks());

describe('панель «Позиции» в карточке заявки', () => {
  it('показывает цену с источником, остаток, склад и срок поставки', async () => {
    mockLines([
      line(),
      line({
        id: 2, name: 'Прокладка', article: 'ПР-1', brand: '', warehouse_id: null, warehouse_name: '', stock_qty_snapshot: null,
        sale_price_vat: null, price_source: 'none', needs_supply: true,
        supply_purchase_price_vat: 800, supply_delivery_time: '3 дня', supply_note: 'под заказ',
      }),
      line({ id: 3, name: 'Масло', sale_price_vat: 450, price_source: 'catalog', warehouse_id: null, warehouse_name: '', stock_qty_snapshot: null }),
    ]);
    render(<RequestLinesPanel requestId={7} companyId="company" canEdit />);
    const first = (await screen.findByText('Фильтр масляный')).closest('li') as HTMLElement;
    expect(within(first).getByText(/Склад: Основной/)).toBeInTheDocument();
    expect(first.textContent).toMatch(/1\s?200,00\s?₽/);
    expect(within(first).getByText('Остаток на момент добавления')).toBeInTheDocument();
    expect(within(first).getByText('5')).toBeInTheDocument();
    const second = screen.getByText('Прокладка').closest('li') as HTMLElement;
    expect(within(second).getByText('Нет цены')).toBeInTheDocument();
    expect(within(second).getByRole('checkbox', { name: 'Нужна цена/условия' })).toBeChecked();
    expect(within(second).getByText('Срок поставки')).toBeInTheDocument();
    expect(within(second).getByText('3 дня')).toBeInTheDocument();
    expect(second.textContent).not.toMatch(/800,00|под заказ/);
    expect(within(screen.getByText('Масло').closest('li') as HTMLElement).getByText('Прайс')).toBeInTheDocument();
    expect(screen.getByText(/Всего: 3 · нужна цена или условия: 1/)).toBeInTheDocument();
  });

  it('пустое состояние подсказывает, откуда добавить позиции', async () => {
    mockLines([]);
    render(<RequestLinesPanel requestId={7} companyId="company" canEdit />);
    expect(await screen.findByText('Позиций нет. Добавьте их на «Остатках» кнопкой «В заявку».')).toBeInTheDocument();
  });

  it('правка количества, отметка «Нужна цена» и удаление уходят в API и обновляют список', async () => {
    const calls = mockLines([line()]);
    const onChanged = vi.fn();
    render(<RequestLinesPanel requestId={7} companyId="company" canEdit onChanged={onChanged} />);
    const user = userEvent.setup();
    const qty = await screen.findByRole('textbox', { name: 'Количество: Фильтр масляный' });
    await user.clear(qty);
    await user.type(qty, '3,5');
    await user.tab();
    await waitFor(() => expect(calls.patch).toEqual([{ id: '1', qty: 3.5 }]));
    await user.click(screen.getByRole('checkbox', { name: 'Нужна цена/условия' }));
    await waitFor(() => expect(calls.patch).toContainEqual({ id: '1', needs_supply: true }));
    await user.click(screen.getByRole('button', { name: 'Удалить позицию Фильтр масляный' }));
    await waitFor(() => expect(calls.deleted).toEqual(['1']));
    expect(onChanged).toHaveBeenCalledTimes(3);
    expect(calls.gets).toBeGreaterThan(3);
  });

  it('неизменённое или неверное количество в API не уходит', async () => {
    const calls = mockLines([line()]);
    render(<RequestLinesPanel requestId={7} companyId="company" canEdit />);
    const user = userEvent.setup();
    const qty = await screen.findByRole('textbox', { name: 'Количество: Фильтр масляный' });
    await user.click(qty);
    await user.tab();
    await user.clear(qty);
    await user.type(qty, '0');
    await user.tab();
    expect(calls.patch).toEqual([]);
    expect(qty).toHaveValue('2');
  });

  it('без права записи правка и удаление недоступны', async () => {
    mockLines([line()], false);
    render(<RequestLinesPanel requestId={7} companyId="company" canEdit />);
    await screen.findByText('Фильтр масляный');
    expect(screen.queryByRole('textbox', { name: /Количество/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Удалить позицию/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Нужна цена/условия' })).toBeDisabled();
  });

  it('снабженец видит свои строки без продажных цен и без переключателей', async () => {
    mockLines([line({ sale_price_vat: null, price_source: null, needs_supply: true })], false);
    render(<RequestLinesPanel requestId={7} companyId="company" canEdit={false} viewerRole="supplier" />);
    await screen.findByText('Фильтр масляный');
    expect(screen.queryByText('Цена с НДС')).toBeNull();
    expect(screen.queryByText('Нет цены')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('Количество')).toBeInTheDocument();
  });

  it('ошибка правки показывается и список перечитывается', async () => {
    const calls = mockLines([line()]);
    server.use(http.patch('/api/requests/7/lines/1', () => HttpResponse.json({ detail: 'Заявка в архиве.' }, { status: 409 })));
    render(<RequestLinesPanel requestId={7} companyId="company" canEdit />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Нужна цена/условия' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Заявка в архиве.');
    await waitFor(() => expect(calls.gets).toBe(2));
  });
});
