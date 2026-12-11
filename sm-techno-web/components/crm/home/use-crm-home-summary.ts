'use client';

import { useCallback } from 'react';

import { fetchCrmHomeSummary, requestJsonWithInit } from '@/lib/api';
import type { RequestRecord } from '@/components/requests/request-board';

import { usePolledResource } from './use-polled-resource';

export type RequestListing = { requests: RequestRecord[]; can_create: boolean };

/** Сводка главной. Если запрос не прошёл (нет доступа, сеть), остальная главная работает, числа сводки показывают «—». */
export function useCrmHomeSummary(companyId: string) {
  const fetcher = useCallback((signal: AbortSignal) => fetchCrmHomeSummary(companyId, signal), [companyId]);
  return usePolledResource(fetcher, 'Не удалось загрузить сводку CRM.');
}

/** Заявки для событий главной: менеджер видит свои, admin и наблюдатель — все заявки компании. */
export function useHomeRequests(companyId: string, mine: boolean) {
  const path = mine ? '/api/requests?mine=true' : '/api/requests';
  const fetcher = useCallback((signal: AbortSignal) => requestJsonWithInit<RequestListing>(path, {
    headers: { 'X-Company-Id': companyId }, signal,
  }, 'Не удалось загрузить события CRM.'), [companyId, path]);
  return usePolledResource(fetcher, 'Не удалось загрузить события CRM.');
}
