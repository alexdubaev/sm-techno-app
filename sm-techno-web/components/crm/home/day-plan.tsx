'use client';

import { AlarmClock, ChevronRight, Clock, MessageCircle, MessageSquareCheck } from 'lucide-react';
import Link from 'next/link';

import { ActionCard } from '@/components/crm/action-queue/action-card';
import { eventHref, type EventKind } from '@/components/crm/home/attention-events';
import { requestUi } from '@/components/requests/request-api';
import { withCompanyContext } from '@/lib/company-context';

import styles from './crm-home.module.css';
import { SEGMENT_LABELS, SEGMENTS, type PlanRow, type Segment } from './home-model';
import { plural } from './plural';

export const PLAN_PREVIEW = 6;

const eventIcons = { overdue: AlarmClock, soon: Clock, message: MessageCircle, answer: MessageSquareCheck };
const eventBadges: Record<EventKind, string> = {
  overdue: 'crm-badge--overdue', soon: 'crm-badge--due', answer: 'crm-badge--ready', message: '',
};
const segmentClass: Record<Segment, string> = {
  overdue: styles.segmentOverdue, today: styles.segmentToday, answers: styles.segmentAnswers,
  invoice: styles.segmentInvoice, other: styles.segmentOther,
};

function EventRow({ row, companyId, isObserver }: { row: Extract<PlanRow, { type: 'event' }>; companyId: string; isObserver: boolean }) {
  const { request, kind, unread, label } = row.event;
  const Icon = eventIcons[kind];
  const subject = request.title || request.client_name || request.contact_name;
  return <Link prefetch={false} href={eventHref(row.event, companyId, isObserver)} className={`crm-control ${styles.eventLink}`}>
    <span className={`crm-badge ${styles.eventIcon} ${eventBadges[kind]}`}>
      <Icon className="size-5" aria-hidden="true" />
    </span>
    <span className={styles.eventText}>
      <span className={styles.eventLabel}>{label}</span>
      <span className={styles.eventSub}>№ {request.id}{subject ? ` · ${subject}` : ''}</span>
    </span>
    {kind !== 'message' && unread > 0 && <span className="crm-badge shrink-0 rounded-full px-2 text-xs font-bold"
      aria-label={`Непрочитанных: ${unread}`}>{unread}</span>}
    <ChevronRight className="size-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
  </Link>;
}

export function DayPlan({ rows, total, companyId, isObserver, loading, errors, onQueueDone, onRetry }: {
  rows: PlanRow[];
  /** Все записи плана на сервере: очередь может быть длиннее показанных 200 карточек. */
  total: number;
  companyId: string;
  isObserver: boolean;
  loading: boolean;
  errors: string[];
  onQueueDone: () => void;
  onRetry: () => void;
}) {
  const counts = SEGMENTS.map((segment) => ({ segment, count: rows.filter((row) => row.segment === segment).length }));
  const sum = counts.reduce((value, entry) => value + entry.count, 0);
  const visible = rows.slice(0, PLAN_PREVIEW);
  const showAll = Math.max(total, rows.length);
  const summary = counts.filter((entry) => entry.count > 0).map((entry) => `${SEGMENT_LABELS[entry.segment]} ${entry.count}`).join(', ');
  return <section className={`crm-panel ${styles.panel}`} aria-labelledby="crm-day-plan-title" aria-busy={loading}>
    <div className={styles.panelHead}>
      <h2 id="crm-day-plan-title" className={styles.panelTitle}>План дня</h2>
      {sum > 0 && <span className={styles.panelNote}>{sum} {plural(sum, ['дело', 'дела', 'дел'])}</span>}
    </div>
    {sum > 0 && <>
      <figure className={styles.segments} aria-label={`Состав плана: ${summary}`}>
        {counts.filter((entry) => entry.count > 0).map(({ segment, count }) =>
          <span key={segment} className={`${styles.segment} ${segmentClass[segment]}`} style={{ flexGrow: count }} />)}
      </figure>
      <ul className={styles.legend} aria-hidden="true">
        {counts.filter((entry) => entry.count > 0).map(({ segment, count }) => <li key={segment} className={styles.legendItem}>
          <span className={`${styles.legendDot} ${segmentClass[segment]}`} />
          <span>{SEGMENT_LABELS[segment]}</span><span className={styles.legendCount}>{count}</span>
        </li>)}
      </ul>
    </>}
    {errors.map((message) => <p key={message} role="alert" className={styles.alert}>{message}</p>)}
    {errors.length > 0 && <button type="button" className={`${requestUi.button} min-h-11 justify-self-start`} onClick={onRetry}>Повторить</button>}
    {loading && !rows.length && <output className={styles.empty}>Загрузка плана…</output>}
    {!loading && !rows.length && !errors.length && <output className={`crm-control ${styles.empty}`}>
      На сегодня всё сделано: просрочек и новых событий нет.
    </output>}
    {!!visible.length && <ul className={styles.list} aria-label="Дела по срочности">
      {visible.map((row) => <li key={row.key} className={styles.listItem}>
        {row.type === 'queue'
          ? <ActionCard item={row.item} companyId={companyId} onDone={onQueueDone} compact />
          : <EventRow row={row} companyId={companyId} isObserver={isObserver} />}
      </li>)}
    </ul>}
    {showAll > PLAN_PREVIEW && <Link prefetch={false} href={withCompanyContext('/crm?queue=all', companyId)}
      className={`${requestUi.button} ${styles.more}`}>Показать все {showAll} →</Link>}
  </section>;
}
