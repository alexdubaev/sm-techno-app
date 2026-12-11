'use client';

import { SlidersHorizontal } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';

import { ActionCard } from '@/components/crm/action-queue/action-card';
import { useActionQueue } from '@/components/crm/action-queue/use-action-queue';
import { BUCKET_LABELS, BUCKETS, countActionQueue, type ActionBucket } from '@/components/offers/offer-status';
import { requestUi } from '@/components/requests/request-api';

const PREVIEW_COUNT = 3;
const MOBILE_BUCKET_LABELS: Record<ActionBucket, string> = {
  answer_no_offer: 'КП нет',
  offer_not_sent: 'Не отправлено',
  contact_due: 'Пора связаться',
  accepted_no_invoice: 'Счёта нет',
};

function bucketParam(value: string | null): ActionBucket | null {
  return BUCKETS.find((bucket) => bucket === value) ?? null;
}

/** CRM home queue. Full results and filters remain on this route and in URL state. */
export function ActionQueuePanel({ companyId }: { companyId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const expanded = params.get('queue') === 'all';
  const bucket = bucketParam(params.get('bucket'));
  const responsibleParam = Number(params.get('responsible'));
  const responsibleId = Number.isInteger(responsibleParam) && responsibleParam > 0 ? responsibleParam : null;
  const onlyStuck = params.get('stuck') === '1';
  const { data, loading, error, reload } = useActionQueue({ companyId, responsibleId, onlyStuck });
  const items = (data?.items ?? []).filter((item) => !bucket || item.bucket === bucket);
  const total = data ? bucket ? data.counts[bucket] : countActionQueue(data.counts) : 0;
  const visibleItems = expanded ? items : items.slice(0, PREVIEW_COUNT);
  const truncatedBuckets = data ? BUCKETS.filter((name) =>
    data.counts[name] > data.items.filter((item) => item.bucket === name).length,
  ) : [];

  function setFilter(name: 'bucket' | 'responsible' | 'stuck', value: string | null) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(name, value); else next.delete(name);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
  }

  function expand() {
    const next = new URLSearchParams(params.toString());
    next.set('queue', 'all');
    router.push(`/crm?${next.toString()}`);
  }

  return <section className="crm-panel min-w-0 p-3 sm:p-4" aria-labelledby="crm-action-queue-title" aria-busy={loading}>
    <header className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <h1 id="crm-action-queue-title" className="min-w-0 px-1 text-xl font-extrabold leading-tight sm:text-2xl">Требует действия</h1>
      </div>
      <button type="button" className={`${requestUi.button} min-h-11 shrink-0 gap-2 px-3 text-sm`} aria-label="Фильтры"
        aria-expanded={filtersOpen} aria-controls="crm-queue-filters" onClick={() => setFiltersOpen((value) => !value)}>
        <SlidersHorizontal className="size-5" aria-hidden="true" /><span>Фильтры</span>
      </button>
    </header>
    {data && <fieldset className="mt-3 grid min-w-0 grid-cols-3 gap-1.5 sm:flex sm:flex-wrap">
      <legend className="sr-only">Тип задачи</legend>
      <button type="button" aria-pressed={!bucket} className={`${!bucket ? requestUi.primary : requestUi.button} min-w-0 text-xs sm:text-sm`}
        onClick={() => setFilter('bucket', null)}>Все · {countActionQueue(data.counts)}</button>
      {BUCKETS.map((name) => {
        const label = `${BUCKET_LABELS[name]} · ${data.counts[name]}`;
        return <button key={name} type="button" aria-pressed={bucket === name} aria-label={label}
          className={`${bucket === name ? requestUi.primary : requestUi.button} min-w-0 text-xs max-sm:px-1 max-sm:leading-tight sm:text-sm`}
          onClick={() => setFilter('bucket', bucket === name ? null : name)}>
          <span className="sm:hidden">{MOBILE_BUCKET_LABELS[name]} · {data.counts[name]}</span>
          <span className="hidden sm:inline">{label}</span>
        </button>;
      })}
    </fieldset>}
    {filtersOpen && <div id="crm-queue-filters" className="crm-control mt-3 flex flex-wrap items-end gap-3 p-3">
      {data?.can_filter_responsible && <label className="grid min-w-0 gap-1 text-sm font-medium">Ответственный
        <select className={`${requestUi.field} max-w-full`} value={responsibleId ?? ''}
          onChange={(event) => setFilter('responsible', event.target.value || null)}>
          <option value="">Все</option>
          {data.responsibles.map((person) => <option key={person.user_id} value={person.user_id}>{person.name}</option>)}
        </select>
      </label>}
      <button type="button" aria-pressed={onlyStuck}
        className={`${onlyStuck ? requestUi.primary : requestUi.button} min-h-11 px-3 text-sm`}
        onClick={() => setFilter('stuck', onlyStuck ? null : '1')}>
        Только просроченные{data ? ` · ${data.stuck_count}` : ''}
      </button>
    </div>}
    {error && <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 px-1 text-sm">
      <span>{error}</span><button type="button" className={requestUi.button} onClick={reload}>Повторить</button>
    </div>}
    {!data && loading && <output className="mt-3 block px-1 text-sm">Загрузка задач…</output>}
    {data && !items.length && !error && <output className="crm-control mt-3 block p-4 text-sm text-[var(--text-secondary)]">
      {total === 0 && !onlyStuck && !responsibleId ? 'Очередь пуста — все задачи обработаны' : 'Нет задач по выбранным условиям.'}
    </output>}
    {!!items.length && <div className="mt-3 grid min-w-0 grid-cols-1 gap-2">
      {visibleItems.map((item, index) => <ActionCard key={item.key} item={item} companyId={companyId} onDone={reload}
        compact={index > 0} />)}
    </div>}
    {!!truncatedBuckets.length && <p className="mt-3 px-1 text-sm text-[var(--text-secondary)]">
      Показаны первые 200 задач в категориях: {truncatedBuckets.map((name) => BUCKET_LABELS[name]).join(', ')}.
    </p>}
    {(expanded || (data && items.length > PREVIEW_COUNT)) && <button type="button" className={`${requestUi.button} mt-3 min-h-11 w-full`}
      onClick={expanded ? () => { const next = new URLSearchParams(params.toString()); next.delete('queue'); router.push(`/crm?${next}`); } : expand}>
      {expanded ? 'Свернуть очередь' : `Показать все · ${items.length}${total > items.length ? '+' : ''}`}
    </button>}
  </section>;
}
