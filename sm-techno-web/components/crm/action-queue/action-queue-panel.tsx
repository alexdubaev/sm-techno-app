'use client';

import Link from 'next/link';

import { ActionCard } from '@/components/crm/action-queue/action-card';
import { useActionQueue } from '@/components/crm/action-queue/use-action-queue';
import { BUCKET_LABELS, BUCKETS } from '@/components/offers/offer-status';
import { requestUi } from '@/components/requests/request-api';
import { withCompanyNavigation } from '@/lib/company-context';

const PANEL_CARDS = 5;

/** Компактный блок «Требует действия» на главной CRM: 4 счётчика-ссылки, до 5 карточек, «Все действия». */
export function ActionQueuePanel({ companyId }: { companyId: string }) {
  const { data, loading, error, reload } = useActionQueue({ companyId, limit: PANEL_CARDS });
  const total = data ? BUCKETS.reduce((sum, bucket) => sum + (data.counts?.[bucket] ?? 0), 0) : 0;

  return <section className="crm-panel min-w-0 p-3" aria-labelledby="crm-action-queue-title" aria-busy={loading}>
    <div className="flex items-center justify-between gap-2">
      <h2 id="crm-action-queue-title" className="min-w-0 px-1 text-lg font-extrabold leading-tight">Требует действия</h2>
      <Link href={withCompanyNavigation('/crm/actions', companyId)} className={`${requestUi.link} text-sm`}>
        Все действия
      </Link>
    </div>
    {error && <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 px-1 text-sm">
      <span>{error}</span>
      <button type="button" className={requestUi.button} onClick={reload}>Повторить</button>
    </div>}
    {!data && loading && <output className="mt-3 block px-1 text-sm">Загрузка действий…</output>}
    {data?.counts && <ul className="mt-3 grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4" aria-label="Группы действий">
      {BUCKETS.map((bucket) => {
        const count = data.counts[bucket] ?? 0;
        const urgent = bucket === 'contact_due' ? data.counts.contact_due_urgent ?? 0 : 0;
        return <li key={bucket} className="min-w-0">
          <Link href={withCompanyNavigation(`/crm/actions?bucket=${bucket}`, companyId)}
            className="crm-control flex min-h-14 min-w-0 flex-col justify-center gap-0.5 px-3 py-2">
            <span className="text-xs leading-tight text-[var(--text-secondary)]">{BUCKET_LABELS[bucket]}</span>
            <span className="text-xl font-extrabold tabular-nums leading-tight">
              {count}
              {urgent > 0 && <span className="ml-2 text-xs font-semibold text-[var(--crm-overdue-text)]">срочных: {urgent}</span>}
            </span>
          </Link>
        </li>;
      })}
    </ul>}
    {data && !error && total === 0 && <output className="crm-control mt-3 block p-4 text-sm text-[var(--text-secondary)]">
      Действий нет — все КП и ответы снабжения обработаны
    </output>}
    {!!data?.items?.length && <div className="mt-3 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      {data.items.map((item) => <ActionCard key={item.key} item={item} companyId={companyId} onDone={reload} />)}
    </div>}
  </section>;
}
