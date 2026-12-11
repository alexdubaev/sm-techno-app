'use client';

// «Воронка КП» на /dashboard: время ответа и отправки, цепочки, потери, «Не сверено» вместо конверсии.
// Каждое число открывается списком записей (items=1); два периода сравниваются рядом.
import Link from 'next/link';
import { useEffect, useId, useMemo, useState } from 'react';

import { useAuth } from '@/components/auth-provider';
import { formatOfferMoney } from '@/components/offers/offer-journal-cards';
import { formatMoscowDateTime } from '@/components/offers/offer-status';
import { requestErrorMessage, requestUi } from '@/components/requests/request-api';
import { fetchActionQueue, fetchOfferFunnel } from '@/lib/api';
import { LEGACY_COMPANY_ID, withCompanyNavigation } from '@/lib/company-context';
import type { CloseReason, FunnelItem, FunnelMetric, FunnelMetricId, OfferFunnel as OfferFunnelData, ResponsibleSummary } from '@/lib/types';

const moscowToday = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

function addDays(day: string, delta: number) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + delta)).toISOString().slice(0, 10);
}

const dayLabel = (day: string) => {
  const [year, month, date] = day.split('-');
  return `${date}.${month}.${year}`;
};

type Range = { start: string; end: string };
const rangeValid = (range: Range) => Boolean(range.start && range.end && range.start <= range.end);
const defaultRange = (): Range => { const end = moscowToday(); return { start: addDays(end, -6), end }; };

const number = (value: number, digits = 1) => value.toLocaleString('ru-RU', { maximumFractionDigits: digits });

/** Главное значение метрики. «Не сверено» и «Нет данных» не превращаются в 0. */
export function metricValue(metric: FunnelMetric): string {
  if (metric.state === 'unverified') return 'Не сверено';
  if (metric.state === 'no_data' || metric.value === null) return 'Нет данных';
  if (metric.unit === 'hours') return `${number(metric.value)} ч`;
  if (metric.unit === 'percent') return `${number(metric.value)} %`;
  if (metric.unit === 'rub') return formatOfferMoney(metric.value);
  return number(metric.value, 0);
}

function metricNote(metric: FunnelMetric): string {
  if (metric.state === 'unverified') return 'Источник оплат не подключён, конверсию не считаем.';
  const parts: string[] = [];
  if (metric.unit === 'hours' && metric.median_hours != null) {
    parts.push(`медиана ${number(metric.median_hours)} ч`);
    if (metric.avg_hours != null) parts.push(`среднее ${number(metric.avg_hours)} ч`);
  }
  if (metric.sum !== null && metric.sum > 0) parts.push(`сумма ${formatOfferMoney(metric.sum)}`);
  return parts.join(' · ');
}

type Selected = { metric: FunnelMetricId; reason: CloseReason | null; title: string };

export function OfferFunnel() {
  const { canViewAdminData, isAdmin, isObserver, companyId } = useAuth();
  if (!(canViewAdminData ?? (isAdmin || isObserver))) return null;
  return <OfferFunnelPanel companyId={companyId ?? LEGACY_COMPANY_ID} />;
}

function OfferFunnelPanel({ companyId }: { companyId: string }) {
  const titleId = useId();
  const [range, setRange] = useState<Range>(defaultRange);
  const [compare, setCompare] = useState(false);
  const [other, setOther] = useState<Range>(() => { const first = defaultRange(); return { start: addDays(first.start, -7), end: addDays(first.start, -1) }; });
  const [responsible, setResponsible] = useState('');
  const [responsibles, setResponsibles] = useState<{ user_id: number; name: string }[]>([]);
  const [byResponsible, setByResponsible] = useState<ResponsibleSummary[]>([]);
  const [selected, setSelected] = useState<Selected | null>(null);

  const [funnel, setFunnel] = useState<{ key: string; data?: OfferFunnelData; error?: string }>();
  const [second, setSecond] = useState<{ key: string; data?: OfferFunnelData; error?: string }>();
  const [list, setList] = useState<{ key: string; items?: FunnelItem[]; error?: string }>();

  const responsibleId = responsible ? Number(responsible) : null;
  const mainKey = `${companyId}|${range.start}|${range.end}|${responsible}`;
  const otherKey = `${companyId}|${other.start}|${other.end}|${responsible}`;
  const listKey = selected ? `${mainKey}|${selected.metric}|${selected.reason ?? ''}` : '';

  // Ответственные берём из очереди действий: тот же список людей компании, которых видит руководитель.
  useEffect(() => {
    const control = new AbortController();
    fetchActionQueue(companyId, {}, control.signal).then(
      (queue) => { if (!control.signal.aborted) { setResponsibles(queue.responsibles); setByResponsible(queue.by_responsible ?? []); } },
      () => undefined,
    );
    return () => control.abort();
  }, [companyId]);

  useEffect(() => {
    if (!rangeValid(range)) return;
    const control = new AbortController();
    fetchOfferFunnel({ start: range.start, end: range.end, responsibleId }, companyId, control.signal).then(
      (data) => { if (!control.signal.aborted) setFunnel({ key: mainKey, data }); },
      (error: unknown) => { if (!control.signal.aborted) setFunnel({ key: mainKey, error: requestErrorMessage(error) }); },
    );
    return () => control.abort();
  }, [companyId, range, responsibleId, mainKey]);

  useEffect(() => {
    if (!compare || !rangeValid(other)) return;
    const control = new AbortController();
    fetchOfferFunnel({ start: other.start, end: other.end, responsibleId }, companyId, control.signal).then(
      (data) => { if (!control.signal.aborted) setSecond({ key: otherKey, data }); },
      (error: unknown) => { if (!control.signal.aborted) setSecond({ key: otherKey, error: requestErrorMessage(error) }); },
    );
    return () => control.abort();
  }, [compare, companyId, other, responsibleId, otherKey]);

  useEffect(() => {
    if (!selected || !rangeValid(range)) return;
    const control = new AbortController();
    fetchOfferFunnel({
      start: range.start, end: range.end, responsibleId, metric: selected.metric, items: true, reason: selected.reason,
    }, companyId, control.signal).then(
      (data) => { if (!control.signal.aborted) setList({ key: listKey, items: data.items ?? [] }); },
      (error: unknown) => { if (!control.signal.aborted) setList({ key: listKey, error: requestErrorMessage(error) }); },
    );
    return () => control.abort();
  }, [companyId, range, responsibleId, selected, listKey]);

  const current = funnel?.key === mainKey ? funnel : undefined;
  const data = current?.data;
  const compared = second?.key === otherKey ? second : undefined;
  const items = list?.key === listKey ? list : undefined;
  const period = `${dayLabel(range.start)} — ${dayLabel(range.end)} (МСК)`;
  const field = `${requestUi.field} w-auto! min-w-0 px-2!`;

  const open = (metric: FunnelMetric, reason: CloseReason | null = null, label?: string) => {
    const same = selected?.metric === metric.id && selected.reason === reason;
    setSelected(same ? null : { metric: metric.id, reason, title: label ?? metric.label });
  };

  // Оформление панелей, бейджей и кнопок CRM (crm-*) действует внутри .crm-request-ui.
  return <div className="crm-request-ui mx-auto w-full max-w-[1320px] min-w-0 px-2.5 pb-4 sm:px-6">
    <section aria-labelledby={titleId} className="app-surface grid min-w-0 gap-4 rounded-2xl p-3 sm:p-5">
      <header className="grid min-w-0 gap-2">
        <h2 id={titleId} className="text-lg font-semibold">Воронка КП</h2>
        <p className="text-sm text-[var(--text-secondary)]">
          Период {period}. Даты в часовом поясе Москвы, обе включительно, не больше 92 дней.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs font-medium">С
            <input type="date" className={field} value={range.start} max="2199-12-31"
              onChange={(event) => { setSelected(null); setRange((value) => ({ ...value, start: event.target.value })); }} />
          </label>
          <label className="grid gap-1 text-xs font-medium">По
            <input type="date" className={field} value={range.end} max="2199-12-31"
              onChange={(event) => { setSelected(null); setRange((value) => ({ ...value, end: event.target.value })); }} />
          </label>
          {responsibles.length > 0 && <label className="grid gap-1 text-xs font-medium">Ответственный
            <select className={field} value={responsible}
              onChange={(event) => { setSelected(null); setResponsible(event.target.value); }}>
              <option value="">Все</option>
              {responsibles.map((person) => <option key={person.user_id} value={person.user_id}>{person.name}</option>)}
            </select>
          </label>}
          <button type="button" aria-pressed={compare} className={compare ? requestUi.primary : requestUi.button}
            onClick={() => setCompare((value) => !value)}>Сравнить периоды</button>
        </div>
        {!rangeValid(range) && <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text,#b42318)]">Дата начала должна быть не позже даты окончания.</p>}
      </header>

      {current?.error && <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text,#b42318)]">{current.error}</p>}
      {!data && !current?.error && rangeValid(range) && <p className="text-sm">Загрузка…</p>}

      {byResponsible.length > 0 && <ResponsibleOverdue rows={byResponsible} />}

      {data && <>
        <ul className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-label="Метрики воронки">
          {data.metrics.map((metric) => <MetricCard key={metric.id} metric={metric} period={period}
            active={selected?.metric === metric.id} activeReason={selected?.metric === metric.id ? selected.reason : null}
            onOpen={open} />)}
        </ul>

        {selected && <section aria-label={`Список: ${selected.title}`} className="grid min-w-0 gap-2">
          <h3 className="text-sm font-semibold">{selected.title}</h3>
          {items?.error && <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text,#b42318)]">{items.error}</p>}
          {!items && <p className="text-sm">Загрузка списка…</p>}
          {items?.items && <FunnelList items={items.items} companyId={companyId} />}
        </section>}

        <section aria-label="Покрытие данных" className="crm-panel grid min-w-0 gap-1 p-3 text-sm">
          <h3 className="text-sm font-semibold">Покрытие</h3>
          <p>Заявки есть с {data.coverage.requests_since ? formatMoscowDateTime(data.coverage.requests_since, { year: true }) : 'неизвестной даты'}.</p>
          <p>Связи заявка ↔ КП есть с {data.coverage.request_offer_links_since ? formatMoscowDateTime(data.coverage.request_offer_links_since, { year: true }) : 'неизвестной даты'}.</p>
          <p>Отправленных КП: {data.coverage.sent_offers}, из них первая отправка восстановлена из прежней отметки: {data.coverage.legacy_first_sent}.</p>
          <p className="text-[var(--text-secondary)]">{data.coverage.note}</p>
        </section>
      </>}

      {compare && <section aria-label="Сравнение периодов" className="grid min-w-0 gap-2">
        <h3 className="text-sm font-semibold">Сравнение периодов</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs font-medium">Второй период, с
            <input type="date" className={field} value={other.start} max="2199-12-31"
              onChange={(event) => setOther((value) => ({ ...value, start: event.target.value }))} />
          </label>
          <label className="grid gap-1 text-xs font-medium">по
            <input type="date" className={field} value={other.end} max="2199-12-31"
              onChange={(event) => setOther((value) => ({ ...value, end: event.target.value }))} />
          </label>
        </div>
        {!rangeValid(other) && <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text,#b42318)]">Дата начала должна быть не позже даты окончания.</p>}
        {compared?.error && <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text,#b42318)]">{compared.error}</p>}
        {data && compared?.data && <CompareTable first={data} second={compared.data} />}
        {rangeValid(other) && !compared && <p className="text-sm">Загрузка…</p>}
      </section>}
    </section>
  </div>;
}

/** «Менеджер × просрочки»: срез очереди действий на сейчас, без привязки к периоду воронки. Без вложенной прокрутки. */
function ResponsibleOverdue({ rows }: { rows: ResponsibleSummary[] }) {
  const columns: [keyof Omit<ResponsibleSummary, 'user_id' | 'name'>, string][] = [
    ['overdue_callbacks', 'Просроченные перезвоны'], ['sent_without_contact', 'Отправлено без контакта'],
    ['answers_without_offer', 'Ответ без КП'], ['offers_in_work', 'КП в работе'],
  ];
  return <section aria-label="Просрочки по менеджерам" className="grid min-w-0 gap-2">
    <h3 className="text-sm font-semibold">Менеджеры и просрочки</h3>
    <ul className="grid min-w-0 gap-2 lg:grid-cols-2">
      {rows.map((row) => <li key={row.user_id} className="crm-panel grid min-w-0 gap-1 p-3">
        <span className="min-w-0 break-words text-sm font-semibold">{row.name}</span>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)] sm:grid-cols-4">
          {columns.map(([key, label]) => <div key={key} className="min-w-0">
            <dt>{label}</dt>
            <dd className="text-sm font-semibold tabular-nums text-[var(--text-primary)]">{row[key]}</dd>
          </div>)}
        </dl>
      </li>)}
    </ul>
  </section>;
}

function MetricCard({ metric, period, active, activeReason, onOpen }: {
  metric: FunnelMetric; period: string; active: boolean; activeReason: CloseReason | null;
  onOpen: (metric: FunnelMetric, reason?: CloseReason | null, label?: string) => void;
}) {
  const countUnit = metric.unit === 'count';
  const note = metricNote(metric);
  const unverified = metric.state === 'unverified';
  const caption = [
    metric.id === 'no_next_step' ? 'На сегодня' : `Период ${period}`,
    `знаменатель: ${metric.denominator ?? 'не используется'}`,
    `источник: ${metric.source}`,
  ].join(' · ');
  const valueText = metricValue(metric);
  return <li data-metric={metric.id} data-state={metric.state} className="crm-panel grid min-w-0 content-start gap-1 p-3">
    <h3 className="min-w-0 break-words text-sm font-semibold">{metric.label}</h3>
    {countUnit && !unverified
      ? <button type="button" aria-pressed={active && activeReason === null} aria-label={`${metric.label}: ${valueText}, открыть список`}
        className="crm-control min-h-11 w-fit px-2 text-left text-2xl! font-bold! tabular-nums underline decoration-dotted underline-offset-4"
        onClick={() => onOpen(metric)}>{valueText}</button>
      : <p className="text-2xl font-bold tabular-nums" data-testid={`value-${metric.id}`}>{valueText}</p>}
    {!countUnit && !unverified && <p className="text-sm">
      Записей{' '}
      <button type="button" aria-pressed={active} aria-label={`${metric.label}: записей ${metric.count}, открыть список`}
        className="crm-control min-h-11 min-w-11 px-2 font-semibold tabular-nums underline decoration-dotted underline-offset-4"
        onClick={() => onOpen(metric)}>{metric.count}</button>
      {metric.denominator !== null && <> из {metric.denominator}</>}
    </p>}
    {countUnit && metric.denominator !== null && <p className="text-sm">Из {metric.denominator}</p>}
    {note && <p className="min-w-0 break-words text-xs text-[var(--text-secondary)]">{note}</p>}
    {metric.breakdown && metric.breakdown.length > 0 && <ul className="grid gap-1">
      {metric.breakdown.map((row) => <li key={row.key}>
        <button type="button" aria-pressed={active && activeReason === row.key}
          className="crm-control flex min-h-11 w-full items-center justify-between gap-2 px-2 text-left text-sm"
          onClick={() => onOpen(metric, row.key as CloseReason, `${metric.label}: ${row.label}`)}>
          <span>{row.label}</span>
          <span className="tabular-nums">{row.count} · {formatOfferMoney(row.sum)}</span>
        </button>
      </li>)}
    </ul>}
    <p className="min-w-0 break-words text-xs text-[var(--text-secondary)]">{metric.period_basis}</p>
    <p className="min-w-0 break-words text-xs text-[var(--text-secondary)]">{caption}</p>
  </li>;
}

function recordHref(item: FunnelItem, companyId: string) {
  if (item.offer_id) return withCompanyNavigation(`/commercial-offers/${item.offer_id}`, companyId);
  if (item.request_id) return withCompanyNavigation(`/requests?request=${item.request_id}`, companyId);
  return null;
}

function FunnelList({ items, companyId }: { items: FunnelItem[]; companyId: string }) {
  if (!items.length) return <p className="text-sm">Записей нет.</p>;
  return <div className="grid min-w-0 gap-1">
    <p className="text-xs text-[var(--text-secondary)]">Записей: {items.length}</p>
    <div className="max-w-full overflow-x-auto rounded-xl border border-[var(--border-color)]">
      <table className="w-full min-w-[620px] border-collapse text-left text-sm">
        <thead className="bg-[#FAFBFD] text-xs text-[var(--text-secondary)]">
          <tr>
            <th scope="col" className="px-3 py-2">Запись</th><th scope="col" className="px-3 py-2">Клиент</th>
            <th scope="col" className="px-3 py-2">Ответственный</th><th scope="col" className="px-3 py-2">Дата</th>
            <th scope="col" className="px-3 py-2 text-right">Часы / сумма</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => {
            const href = recordHref(item, companyId);
            const label = [item.request_number ? `Заявка ${item.request_number}` : '', item.offer_number ? `КП ${item.offer_number}` : '']
              .filter(Boolean).join(' · ') || 'Запись';
            return <tr key={`${item.kind}-${item.request_id}-${item.offer_id}-${index}`} className="border-t border-[var(--border-color)]">
              <td className="px-3 py-2 font-medium">{href ? <Link href={href} className="underline">{label}</Link> : label}</td>
              <td className="px-3 py-2">{item.client_name || 'Клиент не указан'}</td>
              <td className="px-3 py-2">{item.responsible_name || 'не назначен'}</td>
              <td className="px-3 py-2 tabular-nums">{formatMoscowDateTime(item.at, { year: true })}</td>
              <td className="px-3 py-2 text-right tabular-nums">
                {item.value_hours !== null ? `${number(item.value_hours)} ч` : item.amount !== null ? formatOfferMoney(item.amount) : '—'}
              </td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
  </div>;
}

const COMPARED: FunnelMetricId[] = ['answer_to_send', 'no_contact_share'];

function CompareTable({ first, second }: { first: OfferFunnelData; second: OfferFunnelData }) {
  const rows = useMemo(() => COMPARED.map((id) => ({
    id, a: first.metrics.find((metric) => metric.id === id), b: second.metrics.find((metric) => metric.id === id),
  })), [first, second]);
  const cell = (metric?: FunnelMetric) => metric
    ? `${metricValue(metric)} · ${metric.count}${metric.denominator !== null ? ` из ${metric.denominator}` : ''}`
    : '—';
  return <div className="max-w-full overflow-x-auto rounded-xl border border-[var(--border-color)]">
    <table className="w-full min-w-[420px] border-collapse text-left text-sm">
      <thead className="bg-[#FAFBFD] text-xs text-[var(--text-secondary)]">
        <tr>
          <th scope="col" className="px-3 py-2">Метрика</th>
          <th scope="col" className="px-3 py-2">{dayLabel(first.start)} — {dayLabel(first.end)}</th>
          <th scope="col" className="px-3 py-2">{dayLabel(second.start)} — {dayLabel(second.end)}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => <tr key={row.id} data-compare={row.id} className="border-t border-[var(--border-color)]">
          <th scope="row" className="px-3 py-2 font-medium">{row.a?.label ?? row.b?.label}</th>
          <td className="px-3 py-2 tabular-nums">{cell(row.a)}</td>
          <td className="px-3 py-2 tabular-nums">{cell(row.b)}</td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}
