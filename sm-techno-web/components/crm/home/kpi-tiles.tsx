'use client';

import Link from 'next/link';

import { withCompanyContext } from '@/lib/company-context';

import styles from './crm-home.module.css';
import { formatMoneyShort, type Tiles } from './home-model';
import { plural } from './plural';

type TileProps = {
  href: string;
  label: string;
  value: string | null;
  loading: boolean;
  sub: string;
  danger?: boolean;
  money?: boolean;
  progress?: number | null;
};

function Tile({ href, label, value, loading, sub, danger, money, progress }: TileProps) {
  const shown = loading ? '' : value ?? '—';
  const name = loading ? `${label}: загрузка` : `${label}: ${shown}${sub ? `. ${sub}` : ''}`;
  return <li>
    <Link prefetch={false} href={href} aria-label={name} data-tile={label}
      className={`crm-panel ${styles.tile} ${danger ? styles.tileDanger : ''}`}>
      <span className={styles.tileLabel}>{label}</span>
      {loading
        ? <span className={styles.skeleton} aria-hidden="true" />
        : <span className={`${styles.tileValue} ${money ? styles.tileValueMoney : ''} ${danger ? styles.tileValueDanger : ''}`}
          aria-hidden="true"><span key={shown} className={styles.pop}>{shown}</span></span>}
      {progress !== undefined && !loading && <span className={styles.progress} aria-hidden="true">
        <span className={styles.progressFill} style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} />
      </span>}
      {loading ? <span className={`${styles.skeleton} ${styles.skeletonLine}`} aria-hidden="true" />
        : <span className={styles.tileSub} aria-hidden="true">{sub}</span>}
    </Link>
  </li>;
}

const dash = (value: number | null) => value === null ? '—' : String(value);

export function KpiTiles({ tiles, companyId, queueLoading, summaryLoading, requestsLoading }: {
  tiles: Tiles;
  companyId: string;
  queueLoading: boolean;
  summaryLoading: boolean;
  requestsLoading: boolean;
}) {
  const { overdue, today, requests, offers } = tiles;
  const todayTotal = today.total;
  const progress = todayTotal === null || today.done === null ? null : todayTotal > 0 ? Math.min(1, today.done / todayTotal) : 1;
  const todaySub = today.done === null
    ? 'Нет данных за сегодня'
    : [
      todayTotal ? `сделано ${today.done} из ${todayTotal}` : 'задач на сегодня нет',
      // Нулевые части не показываем: на телефоне строка из нулей занимала три строки.
      today.calls ? `${today.calls} ${plural(today.calls, ['звонок', 'звонка', 'звонков'])}` : '',
      today.reminders ? `${today.reminders} ${plural(today.reminders, ['перезвон', 'перезвона', 'перезвонов'])}` : '',
      today.offersSent ? `${today.offersSent} КП отправлено` : '',
    ].filter(Boolean).join(' · ');
  const overdueParts = [
    overdue.reminders ? `${overdue.reminders} ${plural(overdue.reminders, ['перезвон', 'перезвона', 'перезвонов'])}` : '',
    overdue.offers ? `${overdue.offers} КП` : '',
    overdue.requests ? `${overdue.requests} ${plural(overdue.requests, ['заявка', 'заявки', 'заявок'])}` : '',
  ].filter(Boolean);
  const overdueSub = overdue.total === null ? 'Нет данных' : overdueParts.join(' · ') || 'Просрочек нет';
  const requestsSub = requests.total === null
    ? 'Нет данных'
    : `${requests.answers} ${plural(requests.answers, ['ответ', 'ответа', 'ответов'])} · ${requests.messages} ${plural(requests.messages, ['сообщение', 'сообщения', 'сообщений'])}`;
  const queueLink = (query: string) => withCompanyContext(`/crm?queue=all${query}`, companyId);
  return <ul className={styles.tiles} aria-label="Ключевые показатели">
    <Tile href={queueLink('&stuck=1')} label="Просрочено" value={dash(overdue.total)}
      loading={queueLoading || summaryLoading} sub={overdueSub} danger={(overdue.total ?? 0) > 0} />
    <Tile href={queueLink('&bucket=contact_due')} label="На сегодня" value={dash(todayTotal)}
      loading={queueLoading || summaryLoading} sub={todaySub} progress={progress} />
    <Tile href={withCompanyContext('/requests', companyId)} label="Заявки" value={dash(requests.total)}
      loading={requestsLoading} sub={requestsSub} />
    <Tile href={queueLink('')} label="КП в работе" value={offers.amount === null ? null : formatMoneyShort(offers.amount)}
      loading={queueLoading} money
      sub={offers.amount === null ? 'Нет данных' : `${offers.count} КП · ${offers.accepted} согласовано`} />
  </ul>;
}
