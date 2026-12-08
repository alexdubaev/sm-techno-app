'use client';

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import type { CompanyRole } from '@/lib/company-context';
import { useMobileRequestViewport } from './mobile-request-header';
import { dueView, type SupplyKey } from './request-status';

export type RequestPreset = 'active' | 'answers' | 'waiting' | 'not_sent' | 'overdue' | 'archived';
export type RequestLayout = 'list' | 'board';
export type RequestFilters = { mine: boolean; preset: RequestPreset; q: string; stage: number | null; layout: RequestLayout };

const presets: readonly RequestPreset[] = ['active', 'answers', 'waiting', 'not_sent', 'overdue', 'archived'];
// Ключи фильтров в URL. Прочие параметры (request, tab, message, client, new, from) не трогаются.
const filterKeys = ['mine', 'preset', 'q', 'stage', 'layout'] as const;

export function mineStorageKey(companyId: string, userId: number | undefined) {
  return `crm-requests-mine:${companyId}:${userId ?? 'anonymous'}`;
}

const storageListeners = new Set<() => void>();

function subscribeToStorage(callback: () => void) {
  storageListeners.add(callback);
  window.addEventListener('storage', callback);
  return () => {
    storageListeners.delete(callback);
    window.removeEventListener('storage', callback);
  };
}

function readStorage(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Браузер может запретить localStorage; выбор останется в URL.
  }
  storageListeners.forEach((listener) => listener());
}

function parseMine(value: string | null) {
  return value === '1' ? true : value === '0' ? false : null;
}

function parseStage(value: string | null) {
  return value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

function readFilters(params: URLSearchParams, stored: string | null, role: CompanyRole, mobile: boolean | null): RequestFilters {
  const preset = params.get('preset');
  const layout = params.get('layout');
  return {
    mine: parseMine(params.get('mine')) ?? parseMine(stored) ?? role === 'manager',
    preset: presets.includes(preset as RequestPreset) ? (preset as RequestPreset) : 'active',
    q: params.get('q') ?? '',
    stage: parseStage(params.get('stage')),
    layout: layout === 'list' || layout === 'board' ? layout : mobile ? 'list' : 'board',
  };
}

export function useRequestFilters(companyId: string, role: CompanyRole, userId: number | undefined): {
  filters: RequestFilters;
  setFilters: (patch: Partial<RequestFilters>) => void;
  activeCount: number;
  reset: () => void;
} {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const storageKey = mineStorageKey(companyId, userId);
  const stored = useSyncExternalStore(subscribeToStorage, () => readStorage(storageKey), () => null);
  const mobile = useMobileRequestViewport();

  const filters = useMemo(() => readFilters(new URLSearchParams(search), stored, role, mobile), [search, stored, role, mobile]);

  const setFilters = useCallback((patch: Partial<RequestFilters>) => {
    // Быстрые последовательные действия должны читать предыдущую правку уже из адреса.
    const url = new URL(window.location.href);
    const params = url.searchParams;
    const linkedCompany = params.get('companyId');
    if (url.pathname !== pathname || (linkedCompany && linkedCompany !== companyId)) return;
    const next = { ...readFilters(params, readStorage(storageKey), role, mobile), ...patch };
    const explicitMine = patch.mine !== undefined;
    const keepMine = explicitMine || params.has('mine');
    filterKeys.forEach((key) => params.delete(key));
    if (keepMine) {
      params.set('mine', next.mine ? '1' : '0');
    }
    if (next.preset !== 'active') params.set('preset', next.preset);
    if (next.q) params.set('q', next.q);
    if (next.stage !== null) params.set('stage', String(next.stage));
    if (next.layout !== (mobile ? 'list' : 'board')) params.set('layout', next.layout);
    window.history.replaceState(null, '', url);
    if (patch.mine !== undefined) writeStorage(storageKey, patch.mine ? '1' : '0');
  }, [companyId, mobile, pathname, role, storageKey]);

  const reset = useCallback(() => {
    setFilters({ preset: 'active', q: '', stage: null });
  }, [setFilters]);

  const activeCount = Number(filters.preset !== 'active') + Number(filters.q.trim() !== '') + Number(filters.stage !== null);
  return { filters, setFilters, activeCount, reset };
}

/** Параметры запроса списка: серверу уходят только archived, mine и q. */
export function requestListQuery(filters: Pick<RequestFilters, 'mine' | 'preset' | 'q'>) {
  const params = new URLSearchParams();
  if (filters.preset === 'archived') params.set('archived', 'true');
  if (filters.mine) params.set('mine', 'true');
  const q = filters.q.trim();
  if (q) params.set('q', q);
  return params.toString();
}

type PresetRecord = { supply_status?: SupplyKey | null; due_at?: string | null };

/** Подборки, которые считаются на клиенте из уже загруженного списка. */
export function matchesPreset(record: PresetRecord, preset: RequestPreset, now: Date = new Date()) {
  const status = record.supply_status ?? 'none';
  switch (preset) {
    case 'answers':
      return status === 'answered';
    case 'waiting':
      return status === 'pending' || status === 'claimed';
    case 'not_sent':
      return status === 'none';
    case 'overdue':
      return dueView(record.due_at, status === 'answered', now)?.tone === 'overdue';
    default:
      return true;
  }
}
