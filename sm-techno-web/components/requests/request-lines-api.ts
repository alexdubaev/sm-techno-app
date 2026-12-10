import { offerStageView } from '@/components/offers/offer-status';
import type { CloseReason, OfferStage } from '@/lib/types';

// Типы и подписи позиций заявки и КП заявки (контракт B2/B4 из interfaces.md). Ответы /api/requests — snake_case.

export type RequestLineSource = 'stock' | 'catalog' | 'price' | 'valuation' | 'manual';

export type RequestLine = {
  id: number;
  position: number;
  source: RequestLineSource;
  item_id: number | null;
  article: string;
  name: string;
  brand: string;
  unit_name: string;
  qty: number;
  warehouse_id: number | null;
  warehouse_name: string;
  stock_qty_snapshot: number | null;
  /** Продажная цена с НДС из прайса. null у снабженца и у позиции без подтверждённой цены. */
  sale_price_vat: number | null;
  /** null только у снабженца. */
  price_source: 'warehouse' | 'catalog' | 'none' | null;
  needs_supply: boolean;
  note: string;
  supply_purchase_price_vat: number | null;
  supply_delivery_time: string;
  supply_note: string;
  created_at: string;
  updated_at: string;
};

export type RequestLines = { lines: RequestLine[]; can_edit: boolean };

/** Позиция в теле POST /api/requests и POST /api/requests/{id}/lines. Цену клиент не передаёт: её считает сервер. */
export type RequestLineInput = {
  source: Exclude<RequestLineSource, 'manual'>;
  item_id: number;
  warehouse_id: number | null;
  qty: number;
};

/** Ответ POST /api/requests/line-prices: цена и остаток будущей позиции по правилу сервера, ничего не пишет. */
export type RequestLinePrice = {
  item_id: number | null;
  warehouse_id: number | null;
  name?: string;
  warehouse_name?: string;
  stock_qty_snapshot?: number | null;
  sale_price_vat?: number | null;
  price_source?: 'warehouse' | 'catalog' | 'none';
  needs_supply?: boolean;
  /** Товар или склад не найден в выбранной компании. */
  error?: string;
};

export type RequestOffer = {
  id: number;
  number: string;
  status: string;
  sent_at: string | null;
  total_amount: number;
  line_count: number;
  created_at: string;
  created_by_name: string;
  can_open: boolean;
  /** Стадия КП и причина закрытия; нет у старых ответов API. */
  stage?: OfferStage;
  closure_reason?: CloseReason | null;
  mail_reply?: { can_launch: boolean; detail?: string };
};

export type RequestOffers = {
  offers: RequestOffer[];
  can_create: boolean;
  create_blocker: OfferCreateBlocker | null;
  supply_excel?: boolean;
};

export type OfferCreateBlocker = 'no_client' | 'archived' | 'read_only' | 'no_client_access' | 'client_archived';

const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 });
const quantity = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

export function formatRubles(value: number) {
  return rubles.format(value);
}

export function formatQuantity(value: number) {
  return quantity.format(value);
}

/** Источник продажной цены: «Склад: Основной», «Прайс» или «Нет цены». */
export function priceSourceLabel(line: Pick<RequestLine, 'price_source' | 'sale_price_vat' | 'warehouse_name'>) {
  if (line.sale_price_vat === null || line.price_source === 'none') return 'Нет цены';
  if (line.price_source === 'warehouse') return line.warehouse_name ? `Склад: ${line.warehouse_name}` : 'Склад';
  return 'Прайс';
}

/** Подпись стадии КП заявки: единый модуль подписей offer-status.ts. */
export function offerStatusLabel(offer: Pick<RequestOffer, 'status' | 'sent_at'> & Partial<Pick<RequestOffer, 'stage' | 'closure_reason'>>) {
  return offerStageView({
    stage: offer.stage,
    closure: offer.closure_reason ? { reason: offer.closure_reason } : null,
    sentAt: offer.sent_at || (offer.status === 'Отправлено' ? offer.status : null),
  }).label;
}
