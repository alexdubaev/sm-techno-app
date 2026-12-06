'use client';

// «Выбранные позиции» для заявки: корзина менеджера в localStorage, отдельная для компании и пользователя.
// Цена и остаток здесь только для показа, сервер пересчитывает их при добавлении в заявку.
import { useCallback, useMemo, useSyncExternalStore } from 'react';

export type RequestPick = {
  /** `${itemId}:${warehouseId ?? 'no-warehouse'}` */
  key: string;
  source: 'stock' | 'catalog' | 'price' | 'valuation';
  itemId: number;
  warehouseId: number | null;
  warehouseName: string;
  article: string;
  name: string;
  brand: string;
  qty: number;
  priceVat: number | null;
  stockQty: number | null;
};

export const MAX_PICK_QTY = 1_000_000;
const CHANGE_EVENT = 'sm-techno-request-picks-change';
const SOURCES: RequestPick['source'][] = ['stock', 'catalog', 'price', 'valuation'];

export function picksStorageKey(companyId: string, userId: number) {
  return `sm-techno-request-picks:${companyId}:${userId}`;
}

export function pickKey(itemId: number, warehouseId: number | null) {
  return `${itemId}:${warehouseId ?? 'no-warehouse'}`;
}

export function isValidQty(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_PICK_QTY;
}

function isPick(value: unknown): value is RequestPick {
  if (!value || typeof value !== 'object') return false;
  const pick = value as Record<string, unknown>;
  return typeof pick.key === 'string' && SOURCES.includes(pick.source as RequestPick['source'])
    && Number.isInteger(pick.itemId) && (pick.warehouseId === null || Number.isInteger(pick.warehouseId))
    && typeof pick.name === 'string' && typeof pick.article === 'string' && isValidQty(pick.qty);
}

function readRaw(key: string) {
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function parsePicks(raw: string): RequestPick[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter(isPick).map((pick) => ({
      ...pick,
      warehouseName: typeof pick.warehouseName === 'string' ? pick.warehouseName : '',
      brand: typeof pick.brand === 'string' ? pick.brand : '',
      priceVat: typeof pick.priceVat === 'number' ? pick.priceVat : null,
      stockQty: typeof pick.stockQty === 'number' ? pick.stockQty : null,
    })) : [];
  } catch {
    return [];
  }
}

export function loadPicks(companyId: string, userId: number): RequestPick[] {
  return parsePicks(readRaw(picksStorageKey(companyId, userId)));
}

export function savePicks(companyId: string, userId: number, picks: RequestPick[]) {
  const key = picksStorageKey(companyId, userId);
  try {
    if (picks.length) window.localStorage.setItem(key, JSON.stringify(picks));
    else window.localStorage.removeItem(key);
  } catch {
    // Хранилище браузера недоступно: выбор живёт до перезагрузки вкладки.
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: key }));
}

/** Тот же товар и склад: количество суммируется, остальные поля берутся из свежего выбора. */
export function addPick(list: RequestPick[], pick: RequestPick): RequestPick[] {
  const existing = list.find((item) => item.key === pick.key);
  if (!existing) return [...list, pick];
  const qty = Math.min(MAX_PICK_QTY, Math.round((existing.qty + pick.qty) * 1000) / 1000);
  return list.map((item) => (item.key === pick.key ? { ...pick, qty } : item));
}

/** Случайный ключ операции: `[A-Za-z0-9_-]{8,128}`. */
export function newOperationKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function usePicks(companyId: string, userId: number) {
  const storageKey = picksStorageKey(companyId, userId);
  const subscribe = useCallback((notify: () => void) => {
    function sync(event: Event) {
      if (event instanceof StorageEvent ? event.key === storageKey || event.key === null : (event as CustomEvent<string>).detail === storageKey) notify();
    }
    window.addEventListener('storage', sync);
    window.addEventListener(CHANGE_EVENT, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(CHANGE_EVENT, sync);
    };
  }, [storageKey]);
  // Снимок — сырая строка хранилища: она стабильна между рендерами, разбор делается один раз на изменение.
  const raw = useSyncExternalStore(subscribe, () => readRaw(storageKey), () => '');
  const picks = useMemo(() => parsePicks(raw), [raw]);

  const add = useCallback((pick: RequestPick, { onlyIfMissing = false } = {}) => {
    const current = loadPicks(companyId, userId);
    if (onlyIfMissing && current.some((item) => item.key === pick.key)) return;
    savePicks(companyId, userId, addPick(current, pick));
  }, [companyId, userId]);
  const update = useCallback((key: string, qty: number) => {
    if (!isValidQty(qty)) return;
    savePicks(companyId, userId, loadPicks(companyId, userId).map((pick) => (pick.key === key ? { ...pick, qty } : pick)));
  }, [companyId, userId]);
  const remove = useCallback((key: string) => {
    savePicks(companyId, userId, loadPicks(companyId, userId).filter((pick) => pick.key !== key));
  }, [companyId, userId]);
  const clear = useCallback(() => savePicks(companyId, userId, []), [companyId, userId]);

  return { picks, add, update, remove, clear };
}
