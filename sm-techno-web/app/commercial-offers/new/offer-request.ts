// Данные заявки для редактора КП: загрузка через requestsApi и перевод позиций в строки КП.
// Типы позиции заявки объявлены здесь, чтобы не зависеть от components/requests (контракт B2).
import { useEffect, useState } from 'react';

import { requestErrorMessage, requestsApi } from '@/components/requests/request-api';
import type { EditableOfferLine } from './catalog-offer-lines';

export type OfferRequestLine = {
  id: number;
  position: number;
  source: 'stock' | 'catalog' | 'price' | 'valuation' | 'manual';
  item_id: number | null;
  article: string;
  name: string;
  brand: string;
  unit_name: string;
  qty: number;
  warehouse_id: number | null;
  warehouse_name: string;
  stock_qty_snapshot: number | null;
  sale_price_vat: number | null;
  price_source: 'warehouse' | 'catalog' | 'none' | null;
  needs_supply: boolean;
  note: string;
  supply_purchase_price_vat: number | null;
  supply_delivery_time: string;
  supply_note: string;
};

export type OfferRequest = {
  id: number;
  request_number?: string | null;
  title: string;
  client_id: number | null;
  client_name: string | null;
  can_write: boolean;
  archived_at: string | null;
};

type AnswerMessage = { id: number; kind: string; body: string; created_at: string };

export type OfferRequestSource = {
  request: OfferRequest;
  lines: OfferRequestLine[];
  answer: AnswerMessage | null;
  answerFailed: boolean;
};

export type OfferRequestState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; source: OfferRequestSource };

const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' });

/** Закупка от снабжения — только справка рядом с полем цены, в цену она не попадает. */
export function purchaseHint(line: OfferRequestLine) {
  const parts: string[] = [];
  if (line.supply_purchase_price_vat !== null) parts.push(rubles.format(line.supply_purchase_price_vat));
  if (line.supply_delivery_time.trim()) parts.push(`срок ${line.supply_delivery_time.trim()}`);
  if (line.supply_note.trim()) parts.push(line.supply_note.trim());
  return parts.length ? `Закупка (снабжение): ${parts.join(' · ')}` : '';
}

export function linesFromRequest(lines: OfferRequestLine[]): EditableOfferLine[] {
  return [...lines].sort((a, b) => a.position - b.position || a.id - b.id).map((line) => ({
    lineId: `request-line-${line.id}`,
    itemId: line.item_id,
    article: line.article,
    name: line.name,
    brand: line.brand,
    qty: String(line.qty),
    priceVat: line.sale_price_vat !== null ? String(line.sale_price_vat) : '',
    warehouseId: line.warehouse_id,
    warehouseName: line.warehouse_name,
    deliveryTime: '',
    note: '',
    purchaseHint: purchaseHint(line),
  }));
}

type ThreadPage = { messages: AnswerMessage[]; before: number | null; last_answer_id?: number | null };
const MAX_THREAD_PAGES = 20;

/** Последний ответ снабжения по `last_answer_id`: переписка после ответа может быть длиннее одной страницы (50). */
async function findLatestAnswer(requestId: number, signal: AbortSignal, company?: string) {
  let before: number | null = null;
  for (let page = 0; page < MAX_THREAD_PAGES; page += 1) {
    const query: string = before === null ? '' : `?before=${before}`;
    const thread: ThreadPage = await requestsApi<ThreadPage>(`/${requestId}/messages${query}`, 'GET', undefined, signal, company);
    const target = thread.last_answer_id;
    const found = target
      ? thread.messages.find((message) => message.id === target)
      : [...thread.messages].reverse().find((message) => message.kind === 'answer');
    if (found) return found;
    // Нет ответа вовсе или он старше загруженной истории.
    if (thread.last_answer_id === null || thread.before === null) return null;
    before = thread.before;
  }
  return null;
}

export function useOfferRequest(requestId: number | null, companyId: string | null): OfferRequestState {
  const [state, setState] = useState<OfferRequestState & { key?: string }>({ status: 'idle' });
  const key = requestId === null ? '' : `${companyId ?? ''}:${requestId}`;

  useEffect(() => {
    if (requestId === null) return;
    const controller = new AbortController();
    const company = companyId ?? undefined;
    void (async () => {
      try {
        const detail = await requestsApi<{ request: OfferRequest }>(`/${requestId}`, 'GET', undefined, controller.signal, company);
        const { lines } = await requestsApi<{ lines: OfferRequestLine[] }>(`/${requestId}/lines`, 'GET', undefined, controller.signal, company);
        let answer: AnswerMessage | null = null;
        let answerFailed = false;
        try {
          answer = await findLatestAnswer(requestId, controller.signal, company);
        } catch {
          if (controller.signal.aborted) return;
          answerFailed = true;
        }
        if (controller.signal.aborted) return;
        setState({ key, status: 'ready', source: { request: detail.request, lines, answer, answerFailed } });
      } catch (failure) {
        if (controller.signal.aborted) return;
        setState({ key, status: 'error', message: requestErrorMessage(failure) });
      }
    })();
    return () => controller.abort();
  }, [requestId, companyId, key]);

  if (requestId === null) return { status: 'idle' };
  return state.key === key ? state : { status: 'loading' };
}
