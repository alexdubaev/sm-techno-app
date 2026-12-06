'use client';

// Цена будущей позиции по правилу сервера (POST /api/requests/line-prices): склад, исключённый из клиентского
// прайса, цены не даёт. «Выбранные позиции» и подсказка цены в редакторе КП берут цену отсюда, а не из строки
// каталога, чтобы показ не расходился с тем, что сохранит сервер.
import { useEffect, useState } from 'react';
import { requestsApi } from './request-api';
import type { RequestLineInput, RequestLinePrice } from './request-lines-api';

const MAX_PREVIEW = 100;

type Keyed = RequestLineInput & { key: string };
type State = { signature: string; prices: Map<string, RequestLinePrice> | null; failed: boolean };

export function previewLinePrices(lines: RequestLineInput[], companyId?: string, signal?: AbortSignal) {
  // Количество на цену не влияет; сервер требует положительное.
  const body = { lines: lines.slice(0, MAX_PREVIEW).map((line) => ({ ...line, qty: 1 })) };
  return requestsApi<{ lines: RequestLinePrice[] }>('/line-prices', 'POST', body, signal, companyId)
    .then((result) => result.lines);
}

/** prices === null и failed === false — цена ещё загружается. */
export function useLinePrices(lines: Keyed[], companyId?: string): State {
  const signature = JSON.stringify(lines.map(({ key, source, item_id, warehouse_id }) => [key, source, item_id, warehouse_id]));
  const [state, setState] = useState<State>({ signature: '', prices: null, failed: false });
  useEffect(() => {
    const parsed = JSON.parse(signature) as [string, RequestLineInput['source'], number, number | null][];
    if (!parsed.length) return;
    const controller = new AbortController();
    previewLinePrices(parsed.map(([, source, item_id, warehouse_id]) => ({ source, item_id, warehouse_id, qty: 1 })), companyId, controller.signal)
      .then((result) => setState({ signature, prices: new Map(parsed.map(([key], index) => [key, result[index]])), failed: false }))
      .catch(() => { if (!controller.signal.aborted) setState({ signature, prices: null, failed: true }); });
    return () => controller.abort();
  }, [signature, companyId]);
  return state.signature === signature ? state : { signature, prices: null, failed: false };
}
