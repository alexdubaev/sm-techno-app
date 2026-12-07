'use client';

import Link from 'next/link';
import { useEffect, useId, useState, type SubmitEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { pipelineButton, pipelineInput } from '@/components/crm/call-result-form';
import { callOutcomes, dealStages, moneyFromKopecks, pipelineRequest, type ManagerActivity, type ManagerMetrics } from '@/lib/crm-pipeline-api';
import { LEGACY_COMPANY_ID, withCompanyContext } from '@/lib/company-context';
import type { SalesOverview } from '@/lib/admin-dashboard-types';

const categories = {
  all: 'Вся активность', calls: 'Звонки', contacts: 'Контакты', callbacks: 'Перезвоны',
  refusals: 'Отказы', tasks: 'Задачи', overdue: 'Просрочено', completed: 'Выполнено',
  deals: 'Сделки', won: 'Подтверждённые заказы', promised: 'Обещанные КП',
};
type Filter = keyof typeof categories;
const labels = { ...callOutcomes, ...dealStages, active: 'Запланировано', completed: 'Выполнено', overdue: 'Просрочено' };

export function ManagerActivityPanel({ companyId, sales, salesFailed }: { companyId: string; sales?: SalesOverview; salesFailed?: boolean }) {
  const salesOnly = companyId === LEGACY_COMPANY_ID;
  const id = useId();
  const [period, setPeriod] = useState('');
  const [retry, setRetry] = useState(0);
  const [response, setResponse] = useState<{ key: string; report?: ManagerActivity; error?: string; status?: number }>();
  const [manager, setManager] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<number | 'team' | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [recapOpen, setRecapOpen] = useState(false);
  const key = `${companyId}:${period}:${retry}`;
  useEffect(() => {
    if (salesOnly) return;
    const control = new AbortController();
    const query = new URLSearchParams(period);
    query.set('includeItems', 'false');
    void pipelineRequest<ManagerActivity>(companyId, `/api/crm/manager-activity?${query.toString()}`, { signal: control.signal }).then(
      (report) => { if (!control.signal.aborted) setResponse({ key, report }); },
      (error: Error & { status?: number }) => { if (!control.signal.aborted) setResponse({ key, error: error.message, status: error.status }); },
    );
    return () => control.abort();
  }, [companyId, key, period, salesOnly]);
  const current = response?.key === key ? response : undefined;
  const report = current?.report;
  const selectedManager = report?.managers.find((item) => item.id === manager);
  const recap = selectedManager?.metrics ?? report?.totals;
  let summary = 'Загружаем краткую сводку…';
  if (salesOnly) {
    summary = 'Продажи за выбранный период загружаются';
    if (salesFailed) summary = 'Не удалось загрузить продажи за выбранный период';
    else if (sales) summary = `Продажи за период · ${sales.period.start} — ${sales.period.end} · Сотрудники: ${sales.managers.length}`;
  } else if (report) {
    const dates = report.start === report.end
      ? new Date(report.start).toLocaleDateString('ru-RU', { timeZone: 'UTC' }) : `${report.start} — ${report.end}`;
    summary = `${dates} · Звонки: ${report.totals.attempts} · Сотрудники: ${report.managers.length}`;
  } else if (current?.error) {
    summary = current.status === 404 ? 'Нет источника данных по CRM-активности' : 'Не удалось загрузить сводку';
  }
  const open = (target: number | 'team', category: Filter) => {
    setExpanded(expanded === target && filter === category ? null : target);
    setFilter(category);
  };
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const start = values.get('start');
    const end = values.get('end');
    if (typeof start === 'string' && typeof end === 'string') {
      setPeriod(`?${new URLSearchParams({ start, end }).toString()}`);
    }
  };
  return (
    <details className="app-surface group min-w-0 rounded-2xl p-4 sm:p-5">
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg focus-visible:outline-2 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <strong id={id} className="block text-lg">Работа менеджеров</strong>
          <span className="block text-sm text-[var(--text-secondary)]">{summary}</span>
        </span>
        <ChevronDown className="size-5 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="mt-4 grid min-w-0 gap-4">
      {salesOnly ? <LegacySalesSummary sales={sales} manager={manager} onManagerChange={setManager} /> : <>
      {current?.error && <output className="grid gap-2 text-sm text-[var(--text-secondary)]"><p>{current.status === 404 ? 'Для этой компании нет источника отчёта CRM-активности. Продажи компании учитываются в отдельном блоке выше.' : 'Не удалось загрузить сводку. Проверьте соединение и попробуйте ещё раз.'}</p><div className="flex flex-wrap gap-2"><button type="button" className={pipelineButton} onClick={() => setRetry(retry + 1)}>Повторить</button>
        <button type="button" className={pipelineButton} onClick={() => setPeriod('')}>Сегодня</button></div></output>}
      {!current && <output>Загружаем данные…</output>}
      {report && <>
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="grid min-w-0 gap-1">
            Менеджер
            <select className={`${pipelineInput} max-w-64`} value={selectedManager?.id ?? ''} onChange={(event) => {
              const target = Number(event.target.value) || null;
              setManager(target);
              setExpanded(target);
              setFilter('all');
            }}>
              <option value="">Все менеджеры</option>
              {report.managers.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
            </select>
          </label>
          <button type="button" className={pipelineButton} aria-pressed={!period} onClick={() => { setPeriod(''); setRetry(retry + 1); }}>Сегодня</button>
          <details className="min-w-0">
            <summary className="cursor-pointer rounded-sm py-2 font-semibold focus-visible:outline-2">Выбрать период</summary>
            <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
              <label className="grid min-w-0 gap-1">С<input className={pipelineInput} type="date" name="start" defaultValue={report.start} max={report.today} required /></label>
              <label className="grid min-w-0 gap-1">По<input className={pipelineInput} type="date" name="end" defaultValue={report.end} max={report.today} required /></label>
              <button type="submit" className={pipelineButton}>Показать</button>
            </form>
          </details>
        </div>
        {!selectedManager && <div className="grid gap-3">
          <h3 className="font-semibold">Итого по команде</h3>
          <Metrics metrics={report.totals} onSelect={(category) => open('team', category)} />
          {expanded === 'team' && <ActivityLog key={filter} companyId={companyId} report={report} filter={filter} />}
        </div>}
        {!report.managers.length && <p className="text-sm text-[var(--text-secondary)]">Менеджеров пока нет.</p>}
        {(selectedManager ? [selectedManager] : report.managers).map((item) => (
          <div className="grid min-w-0 gap-3 border-t border-[var(--border-color)] pt-3" key={item.id}>
            <button type="button" className="flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-lg text-left focus-visible:outline-2"
              onClick={() => open(item.id, 'all')} aria-expanded={expanded === item.id} aria-controls={`${id}-${item.id}`}>
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <strong className="block">{item.name}</strong>
                <span className="block text-sm text-[var(--text-secondary)]">Звонки {item.metrics.attempts} · Контакты {item.metrics.contacts} · Отказы {item.metrics.refusals} · Сделки {item.metrics.deals}</span>
              </span>
              <ChevronDown className={`size-5 shrink-0 ${expanded === item.id ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            <div id={`${id}-${item.id}`} hidden={expanded !== item.id}>
              {expanded === item.id && <div className="grid gap-3">
                <Metrics metrics={item.metrics} onSelect={(category) => { setFilter(category); }} />
                <ActivityLog key={filter} companyId={companyId} report={report} manager={item.id} filter={filter} />
              </div>}
            </div>
          </div>
        ))}
        {!!(recap?.promisedOffers || recap?.overdue) && <details open={recapOpen} onToggle={(event) => setRecapOpen(event.currentTarget.open)}
          className="min-w-0 border-t border-[var(--border-color)] pt-3">
          <summary className="cursor-pointer rounded-sm py-2 font-semibold focus-visible:outline-2">Обещанные КП и просроченные задачи</summary>
          {recapOpen && <>
            <ActivityLog key={`promised:${selectedManager?.id ?? 'team'}`} companyId={companyId} report={report} manager={selectedManager?.id} filter="promised" />
            <ActivityLog key={`overdue:${selectedManager?.id ?? 'team'}`} companyId={companyId} report={report} manager={selectedManager?.id} filter="overdue" />
          </>}
        </details>}
      </>}
      </>}
      </div>
    </details>
  );
}

function LegacySalesSummary({ sales, manager, onManagerChange }: {
  sales?: SalesOverview;
  manager: number | null;
  onManagerChange: (manager: number | null) => void;
}) {
  const managers = sales?.managers ?? [];
  const selected = managers.find((item) => item.id === manager);
  const total = selected ? selected.salesTotal : sales?.totals.salesTotal;
  const count = selected ? selected.count : sales?.totals.count;
  return <div className="grid min-w-0 gap-4">
    {sales && <>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="grid min-w-0 gap-1">Менеджер
          <select className={`${pipelineInput} max-w-64`} value={selected?.id ?? ''} onChange={(event) => onManagerChange(Number(event.target.value) || null)}>
            <option value="">Вся команда</option>
            {managers.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
          </select>
        </label>
        <p className="text-[var(--text-secondary)]">Период задаётся общим фильтром раздела «Обзор».</p>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 border-y border-[var(--border-color)] py-3">
        <strong className="text-lg">Продажи за период</strong>
        <span className="text-xl font-semibold tabular-nums">{total === undefined ? '—' : moneyFromKopecks(total)}</span>
        <span className="text-sm text-[var(--text-secondary)]">{count === undefined ? 'Нет данных о количестве' : `${count} продаж`}</span>
      </div>
      <div className="grid gap-2">
        <h3 className="font-semibold">Менеджеры</h3>
        {managers.length ? managers.map((item) => <button key={item.id} type="button" className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-color)] py-2 text-left" aria-pressed={manager === item.id} onClick={() => onManagerChange(manager === item.id ? null : item.id)}>
          <span>{item.name}</span><span className="text-sm tabular-nums">{moneyFromKopecks(item.salesTotal)} · {item.count} продаж</span>
        </button>) : <p className="text-sm text-[var(--text-secondary)]">Нет данных по менеджерам за выбранный период.</p>}
      </div>
    </>}
    <p className="rounded-lg border border-[var(--border-color)] p-3 text-sm text-[var(--text-secondary)]">Воронка CRM, звонки и задачи: нет источника данных.</p>
  </div>;
}

function Metrics({ metrics, onSelect }: { metrics: ManagerMetrics; onSelect: (key: Filter) => void }) {
  const indicators: [Filter, number][] = [
    ['calls', metrics.attempts], ['contacts', metrics.contacts], ['refusals', metrics.refusals],
    ['tasks', metrics.tasks], ['overdue', metrics.overdue], ['completed', metrics.completed],
    ['callbacks', metrics.callbacks], ['deals', metrics.deals], ['won', metrics.won],
  ];
  return <div className="grid min-w-0 gap-2 text-sm">
    <div className="grid grid-cols-2 rounded-xl border border-[var(--border-color)] p-2">
      {indicators.map(([filter, value], index) => <button key={filter} type="button" className={`flex min-h-11 items-center justify-between gap-2 border-0 !bg-transparent !shadow-none px-2 py-2 text-left ${index % 2 === 1 ? 'border-l border-[var(--border-color)] pl-3' : ''} ${index > 1 ? 'border-t border-[var(--border-color)]' : ''}`} onClick={() => onSelect(filter)}>
        <span className="text-[var(--text-secondary)]">{categories[filter]}</span> <strong className="tabular-nums">{value}</strong>
      </button>)}
    </div>
    <p className="text-sm text-[var(--text-secondary)]">Назначено клиентов {metrics.assigned} · Разговоры {metrics.conversations} · Сумма заказов {moneyFromKopecks(metrics.wonAmount)} · Конверсия {metrics.conversion === null ? '—' : `${metrics.conversion}%`}</p>
    <div className="grid gap-2">
      <h4 className="text-sm font-semibold">Текущая воронка</h4>
      <dl className="grid max-w-2xl gap-2 rounded-xl border border-[var(--border-color)] p-3">
        {Object.entries(metrics.stages).map(([stage, count]) => {
          const maximum = Math.max(1, ...Object.values(metrics.stages));
          const width = Math.max(count > 0 ? 8 : 0, Math.round(count / maximum * 100));
          return <div className="grid grid-cols-[minmax(0,1fr)_minmax(3rem,1fr)_auto] items-center gap-2 text-sm" key={stage}>
            <dt className="min-w-0 [overflow-wrap:anywhere]">{dealStages[stage as keyof typeof dealStages]}</dt>
            <dd aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-[var(--border-color)]"><span className="block h-full rounded-full bg-[var(--accent-color)]" style={{ width: `${width}%` }} /></dd>
            <dd className="min-w-6 text-right font-semibold tabular-nums">{count}</dd>
          </div>;
        })}
      </dl>
    </div>
  </div>;
}

function ActivityLog({ companyId, report, manager, filter }: {
  companyId: string; report: ManagerActivity; manager?: number; filter: Filter;
}) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ key: string; report?: ManagerActivity; error?: string }>();
  const query = new URLSearchParams({
    start: report.start, end: report.end,
    kind: filter === 'calls' ? 'call' : filter === 'tasks' ? 'task' : filter,
    page: String(page),
  });
  if (manager) query.set('managerId', String(manager));
  const path = `/api/crm/manager-activity?${query.toString()}`;
  const key = `${companyId}:${path}:${retry}`;
  useEffect(() => {
    const control = new AbortController();
    void pipelineRequest<ManagerActivity>(companyId, path, { signal: control.signal }).then(
      (data) => { if (!control.signal.aborted) setResult({ key, report: data }); },
      (error: Error) => { if (!control.signal.aborted) setResult({ key, error: error.message }); },
    );
    return () => control.abort();
  }, [companyId, path, key]);
  const current = result?.key === key ? result : undefined;
  const rows = current?.report?.items;
  const names = new Map(report.managers.map((item) => [item.id, item.name]));
  const format = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: report.timezone });
  return <div className="grid min-w-0 gap-2 text-sm">
    <h4 className="font-semibold">{categories[filter]}</h4>
    {!current && <output>Загружаем записи…</output>}
    {current?.error && <p role="alert">{current.error} <button type="button" className={pipelineButton} onClick={() => setRetry(retry + 1)}>Повторить</button></p>}
    {rows && (rows.length ? <ul className="grid gap-2">{rows.map((row) => <li key={`${row.kind}:${row.id}`} className="grid min-w-0 gap-1 rounded-lg border border-[var(--border-color)] p-3 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <Link className="font-semibold underline" href={withCompanyContext(`/crm?client=${row.clientId}`, companyId)}>{row.clientName}</Link>
        <time dateTime={row.at}>{format.format(new Date(row.at.endsWith('Z') ? row.at : `${row.at}Z`))}</time>
      </div>
      <p className="text-[var(--text-secondary)]">{[!manager && names.get(row.managerId), row.title, labels[row.outcome]].filter(Boolean).join(' · ')}</p>
      {(row.outcome === 'refused' || row.outcome === 'lost') && <p>Причина: {row.reason || 'не указана'}</p>}
      {row.comment && <p className="whitespace-pre-wrap">{row.comment}</p>}
      {row.kind === 'call' && row.dueAt && <p>Перезвон: {format.format(new Date(row.dueAt))}</p>}
    </li>)}</ul> : <p className="text-[var(--text-secondary)]">На этой странице записей нет.</p>)}
    {(page > 1 || current?.report?.page.hasNext) && <nav aria-label={`Страницы журнала: ${categories[filter]}`} className="flex flex-wrap items-center gap-2">
      <button className={pipelineButton} type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Назад</button>
      <span>Страница {page}</span>
      <button className={pipelineButton} type="button" disabled={!current?.report?.page.hasNext} onClick={() => setPage(page + 1)}>Далее</button>
    </nav>}
  </div>;
}
