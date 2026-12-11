'use client';

import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

import { useAuth } from '@/components/auth-provider';
import { useActionQueue } from '@/components/crm/action-queue/use-action-queue';
import { CrmFab } from '@/components/crm/crm-fab';
import { getEvents } from '@/components/crm/home/attention-events';
import { countActionQueue } from '@/components/offers/offer-status';
import { withCompanyContext } from '@/lib/company-context';

import styles from './crm-home.module.css';
import { DayPlan } from './day-plan';
import { buildPlan, computeTiles, moscowDateTitle } from './home-model';
import { KpiTiles } from './kpi-tiles';
import { plural } from './plural';
import { FunnelCard, ManagerCard, TeamCard, WeekCalls } from './side-cards';
import { useCrmHomeSummary, useHomeRequests } from './use-crm-home-summary';

const STALE_AFTER_S = 90;

/** «обновлено N с назад»: тикает раз в секунду, считает от последней успешной загрузки. */
function UpdatedAgo({ loadedAt }: { loadedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (loadedAt === null) return <span className={styles.live}>Загружаем…</span>;
  const seconds = Math.max(0, Math.round((now - loadedAt) / 1000));
  const text = seconds < 10 ? null : seconds < 60
    ? `${seconds} ${plural(seconds, ['секунду', 'секунды', 'секунд'])}`
    : `${Math.floor(seconds / 60)} ${plural(Math.floor(seconds / 60), ['минуту', 'минуты', 'минут'])}`;
  return <span className={styles.live}>
    <span className={`${styles.liveDot} ${seconds > STALE_AFTER_S ? styles.liveDotStale : ''}`} aria-hidden="true" />
    <span>{text ? `обновлено ${text} назад` : 'обновлено только что'}</span>
  </span>;
}

export function CrmHome({ companyId }: { companyId: string }) {
  const { company, isObserver, user } = useAuth();
  const manager = company?.role === 'manager';
  const queue = useActionQueue({ companyId });
  const summary = useCrmHomeSummary(companyId);
  const requests = useHomeRequests(companyId, manager);

  const events = useMemo(() => requests.data
    ? getEvents(requests.data.requests, companyId, user.id, isObserver, new Date(requests.loadedAt ?? 0))
    : null, [requests.data, requests.loadedAt, companyId, user.id, isObserver]);
  const tiles = useMemo(() => computeTiles(queue.data, events, summary.data), [queue.data, events, summary.data]);
  const rows = useMemo(() => buildPlan(queue.data?.items ?? [], events ?? []), [queue.data, events]);
  const total = (queue.data ? countActionQueue(queue.data.counts) : 0) + (events?.length ?? 0);

  const companyScope = summary.data ? summary.data.scope === 'company' : !manager;
  const loadedAt = [queue.loadedAt, summary.loadedAt, requests.loadedAt].reduce<number | null>(
    (latest, value) => value !== null && (latest === null || value > latest) ? value : latest, null);
  const queueLoading = queue.loading && !queue.data;
  const errors = [queue.data ? '' : queue.error, requests.data ? '' : requests.error].filter(Boolean);
  const createHref = withCompanyContext('/requests?new=1&from=crm', companyId);
  const canCreate = !isObserver && requests.data?.can_create;
  const [now] = useState(() => new Date());
  const title = moscowDateTitle(now);

  return <>
    <div className="crm-home-shell w-full min-w-0">
      <div className="crm-home-scroll">
        <div className={styles.home}>
          <header className={styles.header}>
            <div className="grid min-w-0 gap-1.5">
              <h1 className={styles.title}>Сегодня, {title}</h1>
              <div className={styles.meta}>
                {company?.name && <span className={styles.chip}>{company.name}</span>}
                <UpdatedAgo loadedAt={loadedAt} />
              </div>
            </div>
            {canCreate && <Link href={createHref} prefetch={false} className={`crm-control ${styles.quickLink} ${styles.quickRequest}`}>
              <Plus className="size-4" aria-hidden="true" />Заявка
            </Link>}
          </header>
          <KpiTiles tiles={tiles} companyId={companyId} queueLoading={queueLoading}
            summaryLoading={summary.loading} requestsLoading={requests.loading} />
          <div className={styles.columns}>
            <DayPlan rows={rows} total={total} companyId={companyId} isObserver={isObserver}
              loading={queueLoading || requests.loading} errors={errors}
              onQueueDone={queue.reload} onRetry={() => { queue.reload(); requests.reload(); }} />
            <div className={styles.side}>
              {companyScope
                ? <>
                  <FunnelCard companyId={companyId} now={now} />
                  <TeamCard rows={queue.data?.by_responsible ?? []} companyId={companyId} />
                  <WeekCalls week={summary.data?.week} title="Звонки команды" />
                </>
                : <>
                  <ManagerCard summary={summary.data} companyId={companyId} />
                  <WeekCalls week={summary.data?.week} title="Мои звонки" />
                </>}
            </div>
          </div>
        </div>
      </div>
    </div>
    {canCreate && <CrmFab href={createHref} label="Новая заявка" />}
  </>;
}
