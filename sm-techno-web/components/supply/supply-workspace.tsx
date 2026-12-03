'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { CrmSectionNav } from '@/components/crm/crm-section-nav';
import { MobileRequestHeader, mobileRequestTab, requestMessageId, useMobileRequestViewport } from '@/components/requests/mobile-request-header';
import { RequestDeal } from '@/components/requests/request-deal';
import { RequestTelegramSettings } from '@/components/settings/telegram/request-telegram-settings';
import { withCompanyContext } from '@/lib/company-context';
import { RequestChat } from './request-chat';
import { supplyDate, supplyLabels, supplyRequest, type SupplyCard } from './supply-api';

type Status = SupplyCard['supply_status'];
const queue: { id: Status; label: string }[] = [
  { id: 'pending', label: 'Новые' },
  { id: 'claimed', label: 'В работе' },
  { id: 'answered', label: 'Ответы отправлены' },
];

export function SupplyWorkspace({ requestId }: { requestId?: number }) {
  const { company } = useAuth();
  if (!company) return null;
  if (company.role !== 'supplier' && company.role !== 'admin') {
    return <p className="p-4">Доска снабжения недоступна.</p>;
  }
  return <SupplyBoard key={company.id} companyId={company.id} requestId={requestId} />;
}

function SupplyBoard({ companyId, requestId }: { companyId: string; requestId?: number }) {
  const { company } = useAuth();
  const params = useSearchParams();
  const mobile = useMobileRequestViewport();
  const tab = mobileRequestTab(params.get('tab'));
  const fromCrm = company?.role === 'admin' && params.get('from') === 'crm';
  const backPath = fromCrm ? '/crm' : '/supply';
  const backLabel = fromCrm ? 'К ближайшим событиям' : 'К списку';
  const [items, setItems] = useState<SupplyCard[]>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [summaryTarget, setSummaryTarget] = useState<HTMLDivElement | null>(null);
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      if (document.visibilityState === 'hidden') return;
      try {
        const { requests } = await supplyRequest<{ requests: SupplyCard[] }>(companyId, '/api/supply', { signal: controller.signal });
        if (!controller.signal.aborted) {
          setItems(requests);
          setError('');
        }
      } catch (issue) {
        if (!controller.signal.aborted) {
          setItems(undefined);
          setError(issue instanceof Error ? issue.message : 'Не удалось открыть список.');
        }
      }
    }
    void load();
    const interval = window.setInterval(() => void load(), 15_000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [companyId, revision]);

  const selected = items?.find((item) => item.id === requestId);

  return <section aria-labelledby={requestId ? undefined : 'supply-heading'} data-mobile-request-detail={requestId ? '' : undefined}
    className={`mx-auto grid w-full max-w-7xl min-w-0 content-start gap-4 sm:p-6 ${requestId ? 'pb-4' : 'p-4'}`}>
    <div className={`flex-wrap items-center justify-between gap-3 ${requestId ? 'hidden md:flex' : 'flex'}`}>
      <h1 id="supply-heading" className="text-2xl font-semibold">Снабжение</h1>
      <button className="min-h-11 rounded-lg border border-[var(--border-color)] px-3 text-sm font-medium"
        type="button" onClick={reload}>Обновить список</button>
    </div>
    <CrmSectionNav active="supply" className="hidden md:flex" />
    <div className={requestId ? 'hidden md:block' : 'contents'}><RequestTelegramSettings /></div>
    {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
    {!items && !error && <output>Загружаем заявки…</output>}
    {requestId && <article className="grid min-w-0 gap-3 md:rounded-xl md:border md:border-[var(--border-color)] md:p-4">
      <MobileRequestHeader companyId={companyId} route="/supply" requestId={requestId}
        title={selected?.title || selected?.client_name || selected?.contact_name || 'Заявка'}
        client={selected?.client_name || selected?.contact_name} backPath={backPath} backLabel={backLabel}
        tab={tab} query={params.toString()} unread={selected?.unread_count} />
      <div className="hidden flex-wrap items-baseline justify-between gap-2 md:flex">
        <h2 className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">{selected?.title || selected?.client_name || selected?.contact_name || `Заявка №${requestId}`}</h2>
        <Link className="inline-flex min-h-11 items-center font-medium underline" href={withCompanyContext(backPath, companyId)}>{backLabel}</Link>
      </div>
      {selected && <p className="hidden text-sm md:block text-[var(--text-secondary)]">Заявка №{requestId} · {selected.creator_name} · {supplyLabels[selected.supply_status]}</p>}
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <section aria-label="Карточка заявки" className={`min-w-0 gap-3 ${tab === 'card' ? 'grid' : 'hidden md:grid'}`}>
          {selected && <dl className="grid gap-2 text-sm">
            <div><dt className="font-semibold">Контакт</dt><dd className="[overflow-wrap:anywhere]">{selected.contact_name}</dd></div>
            {selected.client_name && <div><dt className="font-semibold">Клиент</dt><dd className="[overflow-wrap:anywhere]">{selected.client_name}</dd></div>}
          </dl>}
          {mobile === false && <div ref={setSummaryTarget} />}
          <RequestDeal key={`deal:${requestId}`} companyId={companyId} requestId={requestId} scope="supply" />
        </section>
        {mobile !== null && <RequestChat key={requestId} companyId={companyId} requestId={requestId} scope="supply" reload={reload}
          mobileTab={mobile ? tab : undefined} messageId={requestMessageId(params.get('message'))}
          creatorName={selected?.creator_name} summaryTarget={mobile ? null : summaryTarget} />}
      </div>
    </article>}
    {!requestId && items && <div className="grid min-w-0 items-start gap-4 lg:grid-cols-3">
      {queue.map(({ id, label }) => {
        const group = items.filter((item) => item.supply_status === id);
        return <section key={id} className="grid min-w-0 gap-3 rounded-xl border border-[var(--border-color)] p-3">
          <h2 className="font-semibold">{label} <span className="text-sm font-normal text-[var(--text-secondary)]">· {group.length}</span></h2>
          {group.length === 0 && <p className="text-sm text-[var(--text-secondary)]">Заявок нет</p>}
          <ul className="grid gap-2">{group.map((item) => <li key={item.id}>
            <Link href={withCompanyContext(`/supply?request=${item.id}`, companyId)}
              className="grid gap-2 rounded-lg border border-[var(--border-color)] p-3 text-sm focus-visible:outline-2">
              <strong className="[overflow-wrap:anywhere]">№{item.id} · {item.title || item.client_name || item.contact_name}</strong>
              <span className="text-[var(--text-secondary)] [overflow-wrap:anywhere]">{item.creator_name}{item.assignee_name && ` · ${item.assignee_name}`}</span>
              {item.due_at && <span>Ответить до <time dateTime={item.due_at}>{supplyDate(item.due_at)}</time></span>}
              {item.unread_count > 0 && <span className="w-fit rounded-md bg-amber-100 px-2 py-1 text-slate-950">Непрочитанные · {item.unread_count}</span>}
            </Link>
          </li>)}</ul>
        </section>;
      })}
    </div>}
  </section>;
}
