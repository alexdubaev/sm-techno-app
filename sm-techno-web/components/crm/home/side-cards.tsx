'use client';

import Link from 'next/link';
import { useCallback } from 'react';

import { metricValue } from '@/components/admin-dashboard/offer-funnel';
import { MailUnreadBadge } from '@/components/crm/mail-unread-badge';
import { fetchOfferFunnel } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';
import type { CrmHomeSummary, ResponsibleSummary } from '@/lib/types';

import styles from './crm-home.module.css';
import { moscowMonth, moscowMonthRange, weekdayShort } from './home-model';
import { plural } from './plural';
import { usePolledResource } from './use-polled-resource';

const dash = (value: number | undefined) => value === undefined ? '—' : String(value);

export function WeekCalls({ week, title }: { week: CrmHomeSummary['week'] | undefined; title: string }) {
  const days = week?.calls_by_day ?? [];
  const max = Math.max(1, ...days.map((day) => day.count));
  const text = days.map((day) => `${weekdayShort(day.date)} ${day.count}`).join(', ');
  return <section className={`crm-panel ${styles.panel}`} aria-label={title}>
    <div className={styles.panelHead}>
      <h2 className={styles.panelTitle}>{title}</h2>
      <span className={styles.panelNote}>за неделю: {dash(week?.calls)}</span>
    </div>
    {days.length ? <figure className={styles.week} aria-label={`${title} по дням: ${text}`}>
      {days.map((day, index) => {
        const today = index === days.length - 1;
        return <div key={day.date} className={styles.weekDay} title={`${day.date}: ${day.count}`}>
          <span className={styles.weekCount}>{day.count > 0 ? day.count : ''}</span>
          <span className={styles.weekBarBox}>
            <span className={`${styles.weekBar} ${today ? styles.weekBarToday : ''}`}
              style={{ height: day.count > 0 ? `${Math.max(8, Math.round(day.count / max * 100))}%` : undefined }} />
          </span>
          <span className={`${styles.weekLabel} ${today ? styles.weekLabelToday : ''}`}>{weekdayShort(day.date)}</span>
        </div>;
      })}
    </figure> : <p className={styles.panelNote}>Нет данных за неделю.</p>}
  </section>;
}

export function ManagerCard({ summary, companyId }: { summary: CrmHomeSummary | null; companyId: string }) {
  const clients = summary?.clients;
  const listHref = withCompanyContext('/crm?view=clients', companyId);
  return <section className={`crm-panel ${styles.panel}`} aria-labelledby="crm-home-clients-title">
    <h2 id="crm-home-clients-title" className={styles.panelTitle}>Мои клиенты</h2>
    <Link prefetch={false} href={listHref} className={`crm-control ${styles.stat}`}
      aria-label={`Давно без звонка, 30 и более дней: ${dash(clients?.stale_30d)}`}>
      <span className={styles.statText}>
        <span className={styles.statLabel}>Давно без звонка</span>
        <span className={styles.statHint}>30+ дней{clients ? ` · ни разу: ${clients.never_contacted}` : ''}</span>
      </span>
      <span className={`${styles.statValue} ${(clients?.stale_30d ?? 0) > 0 ? styles.statValueDanger : ''}`} aria-hidden="true">
        {dash(clients?.stale_30d)}
      </span>
    </Link>
    <Link prefetch={false} href={withCompanyContext('/crm/mail', companyId)} className={`crm-control ${styles.stat}`}>
      <span className={styles.statText}>
        <span className={styles.statLabel}>Почта</span>
        <span className={styles.statHint}>непрочитанные письма</span>
      </span>
      <MailUnreadBadge />
    </Link>
  </section>;
}

export function FunnelCard({ companyId, now }: { companyId: string; now: Date }) {
  const { start, end } = moscowMonthRange(now);
  const fetcher = useCallback((signal: AbortSignal) => fetchOfferFunnel({ start, end }, companyId, signal), [companyId, start, end]);
  const { data, error } = usePolledResource(fetcher, 'Не удалось загрузить воронку КП.');
  const metrics = (data?.metrics ?? []).filter((metric) => metric.state !== 'unverified' && metric.id !== 'no_contact_share' && metric.id !== 'paid_conversion');
  const max = Math.max(1, ...metrics.map((metric) => metric.count));
  return <section className={`crm-panel ${styles.panel}`} aria-labelledby="crm-home-funnel-title">
    <div className={styles.panelHead}>
      <h2 id="crm-home-funnel-title" className={styles.panelTitle}>Воронка КП · {moscowMonth(now)}</h2>
      <Link prefetch={false} href={withCompanyContext('/dashboard', companyId)} className={styles.panelNote}>Подробнее</Link>
    </div>
    {error && !data && <p role="alert" className={styles.alert}>{error}</p>}
    {!data && !error && <span className={`${styles.skeleton} ${styles.skeletonLine}`} aria-label="Загрузка воронки" />}
    {metrics.length > 0 && <ul className={styles.bars} aria-label="Метрики воронки за месяц">
      {metrics.map((metric) => <li key={metric.id} className={styles.barRow} data-metric={metric.id}>
        <span className={styles.barHead}>
          <span className={styles.barName}>{metric.label}</span>
          <span className={styles.barValue}>{metricValue(metric)}</span>
        </span>
        <span className={styles.barTrack} aria-hidden="true">
          <span className={styles.barFill} style={{ width: `${Math.round(metric.count / max * 100)}%` }} />
        </span>
        <span className={styles.barNote}>{metric.count} {plural(metric.count, ['запись', 'записи', 'записей'])}</span>
      </li>)}
    </ul>}
  </section>;
}

export function TeamCard({ rows, companyId }: { rows: ResponsibleSummary[]; companyId: string }) {
  const sorted = rows
    .map((row) => ({ ...row, danger: row.overdue_callbacks + row.sent_without_contact }))
    .filter((row) => row.danger > 0 || row.offers_in_work > 0)
    .sort((a, b) => b.danger - a.danger || b.offers_in_work - a.offers_in_work)
    .slice(0, 6);
  const max = Math.max(1, ...sorted.map((row) => row.offers_in_work));
  return <section className={`crm-panel ${styles.panel}`} aria-labelledby="crm-home-team-title">
    <h2 id="crm-home-team-title" className={styles.panelTitle}>Команда · просрочки</h2>
    {!sorted.length ? <p className={styles.panelNote}>Просрочек у команды нет.</p> : <ul className={styles.bars}>
      {sorted.map((row) => {
        const track = Math.round(Math.max(row.offers_in_work, row.danger) / max * 100);
        const fill = row.offers_in_work > 0 ? Math.min(100, Math.round(row.danger / row.offers_in_work * 100)) : 100;
        return <li key={row.user_id}>
          <Link prefetch={false} href={withCompanyContext(`/crm?queue=all&responsible=${row.user_id}&stuck=1`, companyId)}
            className={`${styles.barRow} ${styles.rowLink}`}
            aria-label={`${row.name}: просрочек ${row.danger}, КП в работе ${row.offers_in_work}`}>
            <span className={styles.barHead}>
              <span className={styles.barName}>{row.name}</span>
              <span className={styles.barValue}>{row.danger} из {row.offers_in_work}</span>
            </span>
            <span className={styles.teamTrack} style={{ width: `${Math.max(track, 8)}%` }} aria-hidden="true">
              <span className={`${styles.barFill} ${styles.barFillDanger}`} style={{ width: `${fill}%`, display: 'block' }} />
            </span>
          </Link>
        </li>;
      })}
    </ul>}
  </section>;
}
