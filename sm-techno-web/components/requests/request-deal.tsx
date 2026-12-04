'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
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
  destination?: boolean;
};

type DealResult = {
  deal: { id: number } | { id: number; title: string; stage: DealStage } | null;
  canCreate: boolean;
};

export function RequestDeal(props: Props) {
  return <DealPanel key={`${props.companyId}:${props.requestId}:${props.scope}`} {...props} />;
}

export function RequestDealDestination({ requestId, scope }: Pick<Props, 'requestId' | 'scope'>) {
  const { company } = useAuth();
  if (!company) return null;
  const back = scope === 'supply' ? '/supply' : '/requests';
  return (
    <section className="crm-request-ui mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap gap-2">
        <Link className="app-action-button app-action-button--secondary min-h-11 px-3"
          href={withCompanyContext(`${back}?request=${requestId}`, company.id)}>К заявке</Link>
        {/* Снабжению карточки клиентов CRM недоступны: ссылка только у менеджера и администратора. */}
        {scope === 'requests' && <ClientCardLink key={`${company.id}:${requestId}`} companyId={company.id} requestId={requestId}
          legacy={company.isLegacy === true} />}
      </div>
      <RequestDeal companyId={company.id} requestId={requestId} scope={scope} destination />
    </section>
  );
}

/** Ссылка в карточку клиента CRM. Карточку по ?client= открывает только SIRNICE, у СМ ТЕХНО — по ?documents=. */
function ClientCardLink({ companyId, requestId, legacy }: { companyId: string; requestId: number; legacy: boolean }) {
  const [clientId, setClientId] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void requestJsonWithInit<{ request: { client_id: number | null } }>(`/api/requests/${requestId}`, {
      headers: { 'X-Company-Id': companyId }, signal: controller.signal,
    }, 'Не удалось получить заявку.').then(({ request }) => {
      if (!controller.signal.aborted) setClientId(request.client_id);
    }, () => undefined);
    return () => controller.abort();
  }, [companyId, requestId]);
  if (!clientId) return null;
  return <Link className="app-action-button min-h-11 px-3"
    href={withCompanyContext(`/crm?${legacy ? 'documents' : 'client'}=${clientId}`, companyId)}>Карточка клиента</Link>;
}

function DealPanel({ companyId, requestId, scope, clientId, archivedAt, reload, destination = false }: Props) {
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
  if (destination) {
    if (error) return <p role="alert" className="text-destructive">{error}</p>;
    if (!result) return <output>Загружаем сделку…</output>;
    if (!deal) return <p>Сделка по заявке ещё не создана.</p>;
    return (
      <div className="crm-panel space-y-2 p-4">
        <h1 className="text-2xl font-semibold">Сделка №{deal.id}</h1>
        {'title' in deal && <p>{deal.title} · {dealStages[deal.stage]}</p>}
      </div>
    );
  }
  if (!deal && !canCreate && !error) return null;

  return (
    <div className="crm-panel space-y-2 p-3 text-sm">
      {deal && (
        <div>
          <Link className="font-medium underline" href={withCompanyContext(`/${scope}/deal/${requestId}`, companyId)}>
            Сделка №{deal.id}
          </Link>
          {scope === 'requests' && 'title' in deal && <>
            <p>{deal.title} · {dealStages[deal.stage]}</p>
            <p className="text-muted-foreground">Клиент закреплён за сделкой.</p>
          </>}
        </div>
      )}
      {canCreate ? (
        <button className="app-action-button min-h-11 px-3" type="button" disabled={busy} onClick={() => void createDeal()}>
          {busy ? 'Создаём сделку…' : 'Создать сделку'}
        </button>
      ) : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </div>
  );
}
