'use client';

import { RefreshCw } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { useAuth } from '@/components/auth-provider';
import { ActionCard } from '@/components/crm/action-queue/action-card';
import { useActionQueue } from '@/components/crm/action-queue/use-action-queue';
import { BUCKET_LABELS, BUCKETS, type ActionBucket } from '@/components/offers/offer-status';
import { requestUi } from '@/components/requests/request-api';

const tabClass = 'min-h-11 px-3 text-sm';

function bucketParam(value: string | null): ActionBucket | null {
  return BUCKETS.find((bucket) => bucket === value) ?? null;
}

function QueueContent({ companyId }: { companyId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const bucket = bucketParam(params.get('bucket'));
  const responsibleParam = Number(params.get('responsible'));
  const responsibleId = Number.isInteger(responsibleParam) && responsibleParam > 0 ? responsibleParam : null;
  const onlyStuck = params.get('stuck') === '1';
  // Все группы грузим одним ответом: вкладки и счётчики не ходят на сервер заново.
  const { data, loading, error, reload } = useActionQueue({ companyId, responsibleId, onlyStuck });

  function setFilter(name: 'bucket' | 'responsible' | 'stuck', value: string | null) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(name, value); else next.delete(name);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
  }

  const items = (data?.items ?? []).filter((item) => !bucket || item.bucket === bucket);
  const total = data ? BUCKETS.reduce((sum, name) => sum + data.counts[name], 0) : 0;

  return <div className="grid min-w-0 gap-3">
    <section className="crm-panel min-w-0 p-3" aria-labelledby="crm-actions-title" aria-busy={loading}>
      <div className="flex items-center justify-between gap-2">
        <h1 id="crm-actions-title" className="min-w-0 px-1 text-[1.38rem] font-extrabold leading-tight">Требует действия</h1>
        <button type="button" className={`${requestUi.button} size-11 !px-0`} aria-label="Обновить действия" disabled={loading} onClick={reload}>
          <RefreshCw className="size-5" aria-hidden="true" />
        </button>
      </div>
      <fieldset className="mt-3 flex min-w-0 flex-wrap gap-1.5">
        <legend className="sr-only">Группа действий</legend>
        <button type="button" aria-pressed={!bucket} className={`${!bucket ? requestUi.primary : requestUi.button} ${tabClass}`}
          onClick={() => setFilter('bucket', null)}>Все{data ? ` · ${total}` : ''}</button>
        {BUCKETS.map((name) => <button key={name} type="button" aria-pressed={bucket === name}
          className={`${bucket === name ? requestUi.primary : requestUi.button} ${tabClass}`}
          onClick={() => setFilter('bucket', name)}>
          {BUCKET_LABELS[name]}{data ? ` · ${data.counts[name]}` : ''}
        </button>)}
      </fieldset>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        {data?.can_filter_responsible && <label className="grid min-w-0 gap-1 text-sm font-medium">Ответственный
          <select className={`${requestUi.field} max-w-full`} value={responsibleId ?? ''}
            onChange={(event) => setFilter('responsible', event.target.value || null)}>
            <option value="">Все</option>
            {data.responsibles.map((person) => <option key={person.user_id} value={person.user_id}>{person.name}</option>)}
          </select>
        </label>}
        <button type="button" aria-pressed={onlyStuck} className={`${onlyStuck ? requestUi.primary : requestUi.button} ${tabClass}`}
          onClick={() => setFilter('stuck', onlyStuck ? null : '1')}>
          Только просроченные и без шага{data ? ` · ${data.stuck_count}` : ''}
        </button>
      </div>
    </section>
    {error && <div role="alert" className="crm-panel flex flex-wrap items-center gap-2 p-3 text-sm">
      <span>{error}</span>
      <button type="button" className={requestUi.button} onClick={reload}>Повторить</button>
    </div>}
    {!data && loading && <output className="block px-1 text-sm">Загрузка действий…</output>}
    {data && !items.length && !error && <output className="crm-panel block p-4 text-sm text-[var(--text-secondary)]">
      {total === 0 && !onlyStuck && !responsibleId
        ? 'Действий нет — все КП и ответы снабжения обработаны'
        : 'Нет записей по выбранным условиям.'}
    </output>}
    {!!items.length && <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 lg:grid-cols-2">
      {items.map((item) => <ActionCard key={item.key} item={item} companyId={companyId}
        assignees={data?.responsibles.map((person) => ({ id: person.user_id, name: person.name }))} onDone={reload} />)}
    </div>}
  </div>;
}

export function ActionQueuePage() {
  const { companyId } = useAuth();
  const loading = <output className="block px-1 text-sm">Загрузка действий…</output>;
  if (!companyId) return loading;
  return <Suspense fallback={loading}><QueueContent key={companyId} companyId={companyId} /></Suspense>;
}
