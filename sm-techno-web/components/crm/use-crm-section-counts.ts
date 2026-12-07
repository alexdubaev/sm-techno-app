'use client';

import { useEffect, useState } from 'react';
import { countActionQueue } from '@/components/offers/offer-status';
import { requestsApi } from '@/components/requests/request-api';
import { isAccessLoss } from '@/components/requests/use-request-data';
import { supplyRequest, type SupplyCard } from '@/components/supply/supply-api';
import { ApiRequestError, fetchActionQueue } from '@/lib/api';
import type { CompanyRole } from '@/lib/company-context';

type CountKey = 'requests' | 'supply' | 'actions';
type SectionCounts = Partial<Record<CountKey, number>>;
type Snapshot = { scope: string; counts: SectionCounts };
type PersonalRequest = { answer_unread?: boolean };

export function useCrmSectionCounts(
  companyId: string | null, userId: number | undefined, role: CompanyRole | undefined, pathname: string,
) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const scope = `${companyId}:${userId}:${role}`;

  useEffect(() => {
    if (!companyId || !userId || !role || role === 'supplier') return;
    const company = companyId;
    const controller = new AbortController();
    const { signal } = controller;
    const canReadOwnRequests = role === 'admin' || role === 'manager';
    let active = false;

    async function read(key: CountKey, getCount: () => Promise<number>) {
      try {
        const count = await getCount();
        if (!signal.aborted) save(key, count);
      } catch (error) {
        if (!signal.aborted && error instanceof ApiRequestError && isAccessLoss(error.status)) save(key, undefined);
      }
    }

    function save(key: CountKey, value: number | undefined) {
      setSnapshot(previous => ({
        scope, counts: { ...(previous?.scope === scope ? previous.counts : {}), [key]: value },
      }));
    }

    async function refresh() {
      if (active || document.visibilityState === 'hidden') return;
      active = true;
      const updates = [read('actions', async () => countActionQueue((await fetchActionQueue(company, {}, signal)).counts))];
      if (canReadOwnRequests) updates.push(read('requests', async () => {
        const { requests } = await requestsApi<{ requests: PersonalRequest[] }>('?mine=1', 'GET', undefined, signal, company);
        return requests.filter(request => request.answer_unread === true).length;
      }));
      if (role === 'admin') updates.push(read('supply', async () => {
        const { requests } = await supplyRequest<{ requests: SupplyCard[] }>(company, '/api/supply', { signal });
        return requests.filter(({ supply_status }) => supply_status === 'pending' || supply_status === 'claimed').length;
      }));
      await Promise.all(updates);
      active = false;
    }

    function refreshVisible() { void refresh(); }
    refreshVisible();
    const timer = window.setInterval(refreshVisible, 30_000);
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [companyId, pathname, role, scope, userId]);

  return snapshot?.scope === scope ? snapshot.counts : {};
}
