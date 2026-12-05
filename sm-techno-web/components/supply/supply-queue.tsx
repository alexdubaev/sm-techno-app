'use client';

import Link from 'next/link';
import { MessageCircle, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DueBadge, RequestStatusChip } from '@/components/requests/request-status-chip';
import { dueView, parseServerDate, sortSupplyQueue, supplyStatus } from '@/components/requests/request-status';
import { requestUi } from '@/components/requests/request-api';
import { withCompanyContext } from '@/lib/company-context';
import { supplyDate, type SupplyCard } from './supply-api';

export type QueueTab = 'free' | 'mine' | 'all' | 'answered';

export const queueTabs: { id: QueueTab; label: string; counted: boolean }[] = [
  { id: 'free', label: 'Свободные', counted: true },
  { id: 'mine', label: 'Мои', counted: true },
  { id: 'all', label: 'Все в работе', counted: true },
  { id: 'answered', label: 'Отвечено', counted: false },
];

export function queueTab(value: string | null | undefined): QueueTab | null {
  return queueTabs.some((tab) => tab.id === value) ? (value as QueueTab) : null;
}

/** Вкладка, в которой лежит заявка: нужна, когда в ссылке вкладка не указана. */
export function tabOfCard(card: SupplyCard, currentUserId?: number): QueueTab {
  if (card.supply_status === 'pending') return 'free';
  if (card.supply_status === 'answered') return 'answered';
  return currentUserId !== undefined && card.assignee_user_id === currentUserId ? 'mine' : 'all';
}

function inTab(card: SupplyCard, tab: QueueTab, currentUserId?: number) {
  if (tab === 'free') return card.supply_status === 'pending';
  if (tab === 'answered') return card.supply_status === 'answered';
  if (card.supply_status !== 'claimed') return false;
  return tab === 'all' || (currentUserId !== undefined && card.assignee_user_id === currentUserId);
}

function matches(card: SupplyCard, query: string) {
  const text = query.trim().toLowerCase().replace(/^[№#]\s*/, '');
  if (!text) return true;
  if (/^\d+$/.test(text) && String(card.id) === text) return true;
  return [card.title, card.client_name, card.contact_name, card.request_number, String(card.id)]
    .some((part) => (part ?? '').toLowerCase().includes(text));
}

/** «ждёт 25 мин», «ждёт 3 ч», «ждёт 2 д» от момента передачи в снабжение. */
export function waitLabel(sentAt: string | null | undefined, now: Date = new Date()) {
  const sent = parseServerDate(sentAt);
  if (!sent) return '';
  const minutes = Math.max(1, Math.floor((now.getTime() - sent.getTime()) / 60_000));
  if (minutes < 60) return `ждёт ${minutes} мин`;
  if (minutes < 24 * 60) return `ждёт ${Math.floor(minutes / 60)} ч`;
  return `ждёт ${Math.floor(minutes / (24 * 60))} д`;
}

const emptyText: Record<QueueTab, string> = {
  free: 'Свободных заявок нет — всё разобрано.',
  mine: 'У вас нет заявок в работе. Возьмите заявку во вкладке «Свободные».',
  all: 'Заявок в работе нет.',
  answered: 'Отвеченных заявок пока нет.',
};

export function SupplyQueue({
  items, tab, onTab, currentUserId, selectedId, companyId, hrefFor, claimingId, notice, onClaim,
}: {
  items: SupplyCard[];
  tab: QueueTab;
  onTab: (tab: QueueTab) => void;
  currentUserId?: number;
  selectedId?: number;
  companyId: string;
  hrefFor: (id: number) => string;
  claimingId: number | null;
  notice: string;
  onClaim: (card: SupplyCard) => void;
}) {
  const [search, setSearch] = useState('');
  const now = new Date();
  const counts = useMemo(() => Object.fromEntries(queueTabs.map(({ id }) => [
    id, items.filter((card) => inTab(card, id, currentUserId)).length,
  ])) as Record<QueueTab, number>, [items, currentUserId]);
  const rows = useMemo(
    () => sortSupplyQueue(items.filter((card) => inTab(card, tab, currentUserId) && matches(card, search))),
    [items, tab, currentUserId, search],
  );

  return <section aria-label="Очередь снабжения" className="grid min-w-0 content-start gap-3">
    <div role="tablist" aria-label="Очередь снабжения" className="flex min-w-0 gap-1 overflow-x-auto pb-1">
      {queueTabs.map(({ id, label, counted }) => {
        const active = id === tab;
        return <button key={id} type="button" role="tab" aria-selected={active} aria-current={active ? 'page' : undefined}
          onClick={() => onTab(id)}
          className="crm-control crm-tab min-h-11 shrink-0 whitespace-nowrap px-3 text-sm font-semibold">
          {counted ? `${label} · ${counts[id]}` : label}
        </button>;
      })}
    </div>
    {/* Поле поиска оформлено как поиск заявок: само поле несёт стиль, иконка внутри. */}
    <label className="relative block min-w-0">
      <Search size={17} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
      <input type="search" aria-label="Поиск по очереди" placeholder="Тема, клиент или номер" value={search}
        onChange={(event) => setSearch(event.target.value)}
        className={`${requestUi.field} pl-9 text-base md:text-sm`} />
    </label>
    {notice && <output className="crm-panel block p-3 text-sm font-semibold">{notice}</output>}
    {rows.length === 0 && <div className="crm-panel grid justify-items-start gap-2 p-4 text-sm">
      <p>{search.trim() ? 'По запросу ничего не найдено.' : emptyText[tab]}</p>
      {search.trim() && <button type="button" className="app-action-button app-action-button--secondary min-h-11 px-3"
        onClick={() => setSearch('')}>Сбросить поиск</button>}
    </div>}
    {rows.length > 0 && <ul className="grid gap-2">{rows.map((card) => {
      const answered = card.supply_status === 'answered';
      const wait = card.supply_status === 'pending' ? waitLabel(card.sent_at, now) : '';
      const subject = card.title || card.client_name || card.contact_name;
      return <li key={card.id} className="crm-control crm-card flex min-w-0 items-stretch gap-2 p-0" aria-current={card.id === selectedId ? 'true' : undefined}>
        <Link href={withCompanyContext(hrefFor(card.id), companyId)} className="grid min-w-0 flex-1 content-start gap-1.5 rounded-[inherit] p-3 text-sm">
          <span className="flex min-w-0 items-baseline justify-between gap-2">
            <strong className="min-w-0 [overflow-wrap:anywhere]">№{card.request_number ?? card.id} · {subject}</strong>
            {card.unread_count > 0 && <span aria-label={`Непрочитанные · ${card.unread_count}`}
              className="crm-badge inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold">
              <MessageCircle size={13} aria-hidden="true" /> {card.unread_count}
            </span>}
          </span>
          <span className="text-[var(--text-secondary)] [overflow-wrap:anywhere]">
            {[card.client_name, card.creator_name, card.stage_name].filter(Boolean).join(' · ')}
          </span>
          <span className="flex flex-wrap items-center gap-1.5">
            {tab === 'all' && <RequestStatusChip view={supplyStatus(card, currentUserId)} />}
            {!answered && <DueBadge view={dueView(card.due_at, false, now)} />}
            {wait && <span className="text-xs text-[var(--text-secondary)]">{wait}</span>}
            {answered && card.answered_at && <span className="text-xs text-[var(--text-secondary)]">
              Ответ {supplyDate(card.answered_at)}{card.assignee_name && ` · ${card.assignee_name}`}
            </span>}
          </span>
        </Link>
        {card.supply_status === 'pending' && <button type="button" disabled={claimingId !== null}
          aria-label={`Взять заявку №${card.request_number ?? card.id}`} onClick={() => onClaim(card)}
          className="app-action-button m-2 min-h-11 shrink-0 self-center px-4">Взять</button>}
      </li>;
    })}</ul>}
  </section>;
}
