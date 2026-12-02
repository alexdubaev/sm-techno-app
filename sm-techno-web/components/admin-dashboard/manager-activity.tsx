'use client';

import Link from 'next/link';
import { useEffect, useId, useState, type SubmitEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { pipelineButton, pipelineInput } from '@/components/crm/call-result-form';
import { callOutcomes, dealStages, moneyFromKopecks, pipelineRequest, type ManagerActivity, type ManagerMetrics } from '@/lib/crm-pipeline-api';
import { withCompanyContext } from '@/lib/company-context';

const categories = {
  all: 'Вся активность', calls: 'Звонки', contacts: 'Контакты', callbacks: 'Перезвоны',
  refusals: 'Отказы', tasks: 'Задачи', overdue: 'Просрочено', completed: 'Выполнено',
  deals: 'Сделки', won: 'Подтверждённые заказы', promised: 'Обещанные КП',
};
type Filter = keyof typeof categories;
const labels = { ...callOutcomes, ...dealStages, active: 'Запланировано', completed: 'Выполнено', overdue: 'Просрочено' };

export function ManagerActivityPanel({ companyId }: { companyId: string }) {
  const id = useId();
  const [period, setPeriod] = useState('');
  const [retry, setRetry] = useState(0);
  const [response, setResponse] = useState<{ key: string; report?: ManagerActivity; error?: string }>();
  const [manager, setManager] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<number | 'team' | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [recapOpen, setRecapOpen] = useState(false);
  const key = `${companyId}:${period}:${retry}`;
  useEffect(() => {
    const control = new AbortController();
    const query = new URLSearchParams(period);
    query.set('includeItems', 'false');
    void pipelineRequest<ManagerActivity>(companyId, `/api/crm/manager-activity?${query.toString()}`, { signal: control.signal }).then(
      (report) => { if (!control.signal.aborted) setResponse({ key, report }); },
      (error: Error) => { if (!control.signal.aborted) setResponse({ key, error: error.message }); },
    );
    return () => control.abort();
  }, [companyId, key, period]);
  const current = response?.key === key ? response : undefined;
  const report = current?.report;
  const selectedManager = report?.managers.find((item) => item.id === manager);
  const recap = selectedManager?.metrics ?? report?.totals;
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
    <section className="app-surface grid min-w-0 gap-4 rounded-2xl p-4 sm:p-5" aria-labelledby={id}>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={id} className="text-lg font-semibold">Работа менеджеров</h2>
        {report && <p className="text-sm text-[var(--text-secondary)]">{report.start === report.end ? new Date(report.start).toLocaleDateString('ru-RU', { timeZone: 'UTC' }) : `${report.start} — ${report.end}`}</p>}
      </header>
      {current?.error && <p role="alert">{current.error} <button type="button" className={pipelineButton} onClick={() => setRetry(retry + 1)}>Повторить</button>
        <button type="button" className={pipelineButton} onClick={() => setPeriod('')}>Сегодня</button></p>}
      {!current && <output>Загружаем сводку…</output>}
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
    </section>
  );
}

function Metrics({ metrics, onSelect }: { metrics: ManagerMetrics; onSelect: (key: Filter) => void }) {
  const indicators: [Filter, number][] = [
    ['calls', metrics.attempts], ['contacts', metrics.contacts], ['refusals', metrics.refusals],
    ['tasks', metrics.tasks], ['overdue', metrics.overdue], ['completed', metrics.completed],
    ['callbacks', metrics.callbacks], ['deals', metrics.deals], ['won', metrics.won],
  ];
  return <div className="grid min-w-0 gap-2 text-sm">
    <div className="flex flex-wrap gap-2">
      {indicators.map(([filter, value]) => <button key={filter} type="button" className={pipelineButton} onClick={() => onSelect(filter)}>
        {categories[filter]} <strong className="tabular-nums">{value}</strong>
      </button>)}
    </div>
    <p className="text-[var(--text-secondary)]">Назначено клиентов {metrics.assigned} · Разговоры {metrics.conversations} · Сумма заказов {moneyFromKopecks(metrics.wonAmount)} · Конверсия {metrics.conversion === null ? '—' : `${metrics.conversion}%`}</p>
    <details>
      <summary className="cursor-pointer py-1 font-semibold">Текущая воронка</summary>
      <dl className="flex flex-wrap gap-x-4 gap-y-1">
        {Object.entries(metrics.stages).map(([stage, count]) => <div className="flex gap-1" key={stage}><dt>{dealStages[stage as keyof typeof dealStages]}</dt><dd>{count}</dd></div>)}
      </dl>
    </details>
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
