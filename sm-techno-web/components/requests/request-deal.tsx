'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { requestJsonWithInit } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';
import { dealStages, type DealStage } from '@/lib/crm-pipeline-api';

type Props = {
  companyId: string;
  requestId: number;
  scope: 'requests' | 'supply';
  clientId?: number | null;
  archivedAt?: string | null;
  reload?: () => void;
};

type DealResult = {
  deal: { id: number } | { id: number; title: string; stage: DealStage } | null;
  canCreate: boolean;
};

export function RequestDeal(props: Props) {
  return <DealPanel key={`${props.companyId}:${props.requestId}:${props.scope}`} {...props} />;
}

function DealPanel({ companyId, requestId, scope, clientId, archivedAt, reload }: Props) {
  const [result, setResult] = useState<DealResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = `/api/requests/${requestId}/deal`;

  useEffect(() => {
    const controller = new AbortController();
    void requestJsonWithInit<DealResult>(path, {
      headers: { 'X-Company-Id': companyId },
      signal: controller.signal,
    }, 'Не удалось получить данные о сделке.').then((value) => {
      if (!controller.signal.aborted) {
        setResult(value);
        setError('');
      }
    }, (failure: unknown) => {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : 'Не удалось получить данные о сделке.');
      }
    });
    return () => controller.abort();
  }, [path, companyId, clientId, archivedAt]);

  async function createDeal() {
    setBusy(true);
    setError('');
    try {
      const value = await requestJsonWithInit<DealResult>(path, {
        method: 'POST',
        headers: { 'X-Company-Id': companyId },
      }, 'Не удалось создать сделку.');
      setResult(value);
      reload?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Не удалось создать сделку.');
    } finally {
      setBusy(false);
    }
  }

  const deal = result?.deal;
  const canCreate = scope === 'requests' && result?.canCreate && !archivedAt;
  if (!deal && !canCreate && !error) return null;

  const anchor = `request-deal-${requestId}`;
  return (
    <div id={anchor} className="space-y-2 text-sm">
      {deal && scope === 'requests' && 'title' in deal ? (
        <div>
          <Link className="font-medium underline" href={withCompanyContext(`/requests?request=${requestId}#${anchor}`, companyId)}>
            Сделка №{deal.id}
          </Link>
          <p>{deal.title} · {dealStages[deal.stage]}</p>
          <p className="text-muted-foreground">Клиент закреплён за сделкой.</p>
        </div>
      ) : deal ? (
        <p>Сделка №{deal.id}</p>
      ) : null}
      {canCreate ? (
        <Button type="button" disabled={busy} onClick={() => void createDeal()}>
          {busy ? 'Создаём сделку…' : 'Создать сделку'}
        </Button>
      ) : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </div>
  );
}
