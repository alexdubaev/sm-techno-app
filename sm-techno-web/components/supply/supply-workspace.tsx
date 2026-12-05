'use client';

import Link from 'next/link';
import { Ellipsis, Phone, RefreshCw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { CrmSheet } from '@/components/crm/crm-sheet';
import { MobileRequestHeader, mobileRequestTab, requestMessageId, useMobileRequestViewport } from '@/components/requests/mobile-request-header';
import { RequestDeal } from '@/components/requests/request-deal';
import { RequestLinesPanel } from '@/components/requests/request-lines';
import { dueView, supplyStatus } from '@/components/requests/request-status';
import { DueBadge, RequestStatusChip } from '@/components/requests/request-status-chip';
import { RequestTelegramSettings } from '@/components/settings/telegram/request-telegram-settings';
import { ApiRequestError } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';
import { RequestChat } from './request-chat';
import { supplyRequest, type SupplyCard } from './supply-api';
import { queueTab, SupplyQueue, tabOfCard, type QueueTab } from './supply-queue';

export function SupplyWorkspace({ requestId }: { requestId?: number }) {
  const { company } = useAuth();
  if (!company) return null;
  if (company.role !== 'supplier' && company.role !== 'admin') {
    return <p className="p-4">Доска снабжения недоступна.</p>;
  }
  return <SupplyBoard key={company.id} companyId={company.id} requestId={requestId} />;
}

function SupplyBoard({ companyId, requestId }: { companyId: string; requestId?: number }) {
  const { company, user } = useAuth();
  const params = useSearchParams();
  const fromCrm = company?.role === 'admin' && params.get('from') === 'crm';
  const [items, setItems] = useState<SupplyCard[]>();
  const [error, setError] = useState('');
  const [accessDenied, setAccessDenied] = useState(false);
  const [revision, setRevision] = useState(0);
  const [claimingId, setClaimingId] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const selected = items?.find((item) => item.id === requestId);
  // Вкладка из ссылки, иначе та, где лежит открытая заявка, иначе «Свободные».
  const tab = queueTab(params.get('queue')) ?? (selected ? tabOfCard(selected, user?.id) : 'free');
  const backPath = fromCrm ? '/crm' : `/supply?queue=${tab}`;
  const backLabel = fromCrm ? 'К ближайшим событиям' : 'К списку';

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading || document.visibilityState === 'hidden') return;
      loading = true;
      try {
        const { requests } = await supplyRequest<{ requests: SupplyCard[] }>(companyId, '/api/supply', { signal: controller.signal });
        if (!controller.signal.aborted) {
          setItems(requests);
          setError('');
          setAccessDenied(false);
        }
      } catch (issue) {
        if (!controller.signal.aborted) {
          const lost = issue instanceof ApiRequestError && [401, 403, 404].includes(issue.status);
          // Временный сбой опроса оставляет прежнюю очередь и данные открытой заявки; потеря доступа их убирает.
          if (lost) {
            setItems(undefined);
            setAccessDenied(true);
          }
          setError(issue instanceof Error ? issue.message : 'Не удалось открыть список.');
        }
      } finally {
        loading = false;
      }
    }
    void load();
    const interval = window.setInterval(() => void load(), 15_000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [companyId, revision]);

  function selectTab(next: QueueTab) {
    setNotice('');
    const url = new URL(window.location.href);
    url.searchParams.set('queue', next);
    window.history.replaceState(null, '', url);
  }

  async function claim(card: SupplyCard) {
    setClaimingId(card.id);
    setNotice('');
    try {
      await supplyRequest(companyId, `/api/supply/${card.id}/claim`, { method: 'POST' });
      setNotice(`Заявка №${card.request_number ?? card.id} взята в работу. Она во вкладке «Мои».`);
    } catch (issue) {
      const fallback = issue instanceof Error ? issue.message : 'Не удалось взять заявку.';
      if (issue instanceof ApiRequestError && issue.status === 409) {
        // Список мог устареть: берём свежий и называем, кто взял заявку.
        try {
          const fresh = await supplyRequest<{ requests: SupplyCard[] }>(companyId, '/api/supply');
          setItems(fresh.requests);
          const who = fresh.requests.find((item) => item.id === card.id)?.assignee_name;
          setNotice(who ? `Заявку уже взял ${who}` : fallback);
        } catch {
          setNotice(fallback);
        }
      } else {
        setNotice(fallback);
      }
    } finally {
      setClaimingId(null);
      reload();
    }
  }

  function hrefFor(id: number) {
    const next = new URLSearchParams({ request: String(id), queue: tab });
    if (fromCrm) next.set('from', 'crm');
    return `/supply?${next}`;
  }

  return <section aria-labelledby={requestId ? undefined : 'supply-heading'} data-mobile-request-detail={requestId ? '' : undefined}
    className="crm-request-ui grid w-full min-w-0 content-start gap-4 pb-4">
    <div className={`crm-panel flex-wrap items-center justify-between gap-3 p-3 ${requestId ? 'hidden md:flex' : 'flex'}`}>
      <h1 id="supply-heading" className="text-2xl font-semibold">Снабжение</h1>
      <SupplySettings onRefresh={reload} />
    </div>
    {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
    {!items && !error && <output>Загружаем заявки…</output>}
    <div className={requestId ? 'grid min-w-0 items-start gap-4 md:grid-cols-[minmax(17rem,22rem)_minmax(0,1fr)]' : 'contents'}>
      {items && <div className={requestId ? 'hidden min-w-0 md:block' : 'contents'}>
        <SupplyQueue items={items} tab={tab} onTab={selectTab} currentUserId={user?.id} selectedId={requestId}
          companyId={companyId} hrefFor={hrefFor} claimingId={claimingId} notice={notice} onClaim={(card) => void claim(card)} />
      </div>}
      {requestId && (accessDenied ? <Link className="app-action-button app-action-button--secondary min-h-11 px-3"
        href={withCompanyContext(backPath, companyId)}>{backLabel}</Link>
        : <SupplyRequestDetail key={requestId} companyId={companyId} requestId={requestId} selected={selected}
          currentUserId={user?.id} backPath={backPath} backLabel={backLabel} query={params.toString()} reload={reload} />)}
    </div>
  </section>;
}

/** Редкие действия снабжения (обновление, Telegram) — в шторке, а не над очередью при каждом входе. */
function SupplySettings({ onRefresh }: { onRefresh: () => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="crm-control grid size-11 shrink-0 place-items-center" aria-label="Настройки снабжения"
      onClick={() => setOpen(true)}>
      <Ellipsis size={20} aria-hidden="true" />
    </button>
    <CrmSheet open={open} onClose={() => setOpen(false)} title="Настройки снабжения">
      <div className="grid gap-3">
        <button type="button" className="app-action-button app-action-button--secondary min-h-11 justify-self-start gap-2 px-3"
          onClick={() => { onRefresh(); setOpen(false); }}>
          <RefreshCw size={17} aria-hidden="true" /> Обновить список
        </button>
        <RequestTelegramSettings />
      </div>
    </CrmSheet>
  </>;
}

function SupplyRequestDetail({ companyId, requestId, selected, currentUserId, backPath, backLabel, query, reload }: {
  companyId: string; requestId: number; selected?: SupplyCard; currentUserId?: number;
  backPath: string; backLabel: string; query: string; reload: () => void;
}) {
  const mobile = useMobileRequestViewport();
  const { company } = useAuth();
  const params = new URLSearchParams(query);
  const tab = mobileRequestTab(params.get('tab'));
  const [summaryTarget, setSummaryTarget] = useState<HTMLDivElement | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const onAccessLost = useCallback(() => setUnavailable(true), []);
  const back = <Link className="app-action-button app-action-button--secondary min-h-11 px-3"
    href={withCompanyContext(backPath, companyId)}>{backLabel}</Link>;
  const title = selected?.title || selected?.client_name || selected?.contact_name;
  const phone = selected?.contact_phone?.trim();
  // Контакт, совпадающий с клиентом, не повторяем (аудит F21).
  const contact = selected?.contact_name && selected.contact_name !== selected.client_name ? selected.contact_name : '';
  const due = selected ? dueView(selected.due_at, selected.supply_status === 'answered') : null;

  if (unavailable) return <div className="crm-panel p-4">
    <p role="alert">Заявка недоступна.</p>
    {back}
  </div>;
  return <article className="crm-panel crm-desktop-panel grid min-w-0 gap-3 md:p-4">
    <MobileRequestHeader companyId={companyId} route="/supply" requestId={requestId} requestNumber={selected?.request_number}
      title={title || 'Заявка'} client={selected?.client_name || selected?.contact_name} phone={phone}
      backPath={backPath} backLabel={backLabel} tab={tab} query={query} unread={selected?.unread_count} />
    <div className="hidden min-w-0 gap-2 md:grid">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="min-w-0 text-[1.3125rem]! font-bold! leading-tight! [overflow-wrap:anywhere]">{title || `Заявка №${requestId}`}</h2>
        {back}
      </div>
      {selected && <p className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-secondary)]">
        <span>Заявка №{selected.request_number ?? requestId}</span>
        <RequestStatusChip view={supplyStatus(selected, currentUserId)} />
      </p>}
    </div>
    <div className="grid min-w-0 items-start gap-4 2xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <section aria-label="Карточка заявки" className={`min-w-0 gap-3 ${tab === 'card' ? 'grid' : 'hidden md:grid'}`}>
        {selected && <dl className="crm-panel grid gap-2 p-3 text-sm sm:grid-cols-2">
          <div className="sm:col-span-2"><dt className="font-semibold">Что нужно</dt><dd className="[overflow-wrap:anywhere]">{selected.title || '—'}</dd></div>
          {selected.client_name && <div><dt className="font-semibold">Клиент</dt><dd className="[overflow-wrap:anywhere]">{selected.client_name}</dd></div>}
          {(contact || phone) && <div>
            <dt className="font-semibold">Контакт</dt>
            <dd className="grid gap-1 [overflow-wrap:anywhere]">
              {contact && <span>{contact}</span>}
              {phone && <a className="crm-control inline-flex min-h-11 w-fit items-center gap-2 px-3" href={`tel:${phone.replace(/[^\d+]/g, '')}`}>
                <Phone size={16} aria-hidden="true" /> {phone}
              </a>}
            </dd>
          </div>}
          {selected.stage_name && <div><dt className="font-semibold">Этап</dt><dd>{selected.stage_name}</dd></div>}
          <div><dt className="font-semibold">Менеджер</dt><dd className="[overflow-wrap:anywhere]">{selected.creator_name}</dd></div>
          {due && <div><dt className="font-semibold">Срок ответа</dt><dd><DueBadge view={due} /></dd></div>}
        </dl>}
        {/* Снабженец видит только позиции, у которых нужна цена или условия, без продажных цен. */}
        <RequestLinesPanel requestId={requestId} companyId={companyId} canEdit={false} viewerRole={company?.role} />
        {mobile === false && <div ref={setSummaryTarget} />}
        <RequestDeal companyId={companyId} requestId={requestId} scope="supply" />
      </section>
      {mobile !== null && <RequestChat companyId={companyId} requestId={requestId} scope="supply" reload={reload} onAccessLost={onAccessLost}
        mobileTab={mobile ? tab : undefined} messageId={requestMessageId(params.get('message'))}
        creatorName={selected?.creator_name} summaryTarget={mobile ? null : summaryTarget} />}
    </div>
  </article>;
}
