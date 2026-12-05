'use client';

// Список заявок по срочности: одна карточка RequestListItem для телефонного списка и мастер-колонки десктопа.
import Link from 'next/link';
import type { DragEvent, ReactNode } from 'react';
import { Building2, MessageCircle } from 'lucide-react';
import { RequestStatusChip, DueBadge } from './request-status-chip';
import { dueView, managerStatus } from './request-status';
import type { RequestRecord, Stage } from './request-board';

export function requestsCountLabel(count: number) {
  const tens = count % 100;
  const ones = count % 10;
  const word = tens >= 11 && tens <= 14 ? 'заявок' : ones === 1 ? 'заявка' : ones >= 2 && ones <= 4 ? 'заявки' : 'заявок';
  return `${count} ${word}`;
}

export function isOverdue(request: RequestRecord, now: Date) {
  return dueView(request.due_at, request.supply_status === 'answered', now)?.tone === 'overdue';
}

export function RequestListItem({ request, href, now, stage, selected, onDragStart, onDragEnd }: {
  request: RequestRecord; href: string; now: Date; stage?: string; selected?: boolean;
  onDragStart?: (event: DragEvent<HTMLAnchorElement>) => void; onDragEnd?: () => void;
}) {
  const title = request.title || request.contact_name;
  const unread = request.unread_count ?? 0;
  const status = managerStatus(request);
  const due = dueView(request.due_at, request.supply_status === 'answered', now);
  return <li className="min-w-0">
    <Link href={href} aria-current={selected || undefined} scroll={false} draggable={Boolean(onDragStart)}
      onDragStart={onDragStart} onDragEnd={onDragEnd} data-request-id={request.id}
      className={`crm-panel crm-card grid min-h-11 min-w-0 gap-1.5 p-3 text-sm ${onDragStart ? 'cursor-grab active:cursor-grabbing' : ''}`}>
      <span className="flex min-w-0 items-start justify-between gap-2">
        <strong className="line-clamp-2 min-w-0 text-[15px] leading-snug [overflow-wrap:anywhere]">№{request.request_number ?? request.id} · {title}</strong>
        {unread > 0 && <span aria-label={`Непрочитанные · ${unread}`}
          className="crm-badge inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold">
          <MessageCircle size={13} aria-hidden="true" /> {unread}
        </span>}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">
        <Building2 size={15} className="shrink-0" aria-hidden="true" />
        <span className="truncate">{request.client_name || request.contact_name}</span>
        {stage && <span className="ml-auto shrink-0 pl-1 text-xs font-medium">{stage}</span>}
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <RequestStatusChip view={status} />
        <DueBadge view={due} />
      </span>
    </Link>
  </li>;
}

export function RequestList({ children, label, columns = false }: { children: ReactNode; label: string; columns?: boolean }) {
  return <ul aria-label={label} className={`grid min-w-0 gap-2 ${columns ? 'md:grid-cols-2 xl:grid-cols-3' : ''}`}>{children}</ul>;
}

export function RequestsEmpty({ title, action }: { title: string; action?: ReactNode }) {
  return <div className="crm-panel grid justify-items-start gap-2 p-4 text-sm">
    <p className="font-medium">{title}</p>
    {action}
  </div>;
}

/** Телефонная «Доска»: вкладки этапов с числами, прокрутка по горизонтали, без стрелок. */
export function StageTabs({ stages, selected, counts, overdue, onSelect }: {
  stages: Stage[]; selected: number | undefined; counts: Map<number, number>; overdue: Map<number, number>;
  onSelect: (stage: Stage) => void;
}) {
  return <nav aria-label="Этапы заявок" className="-mx-2 overflow-x-auto px-2 pb-1 [scrollbar-width:none]">
    <div className="flex w-max gap-1.5">
      {stages.map((stage) => {
        const late = overdue.get(stage.id) ?? 0;
        return <button key={stage.id} type="button" aria-pressed={selected === stage.id} onClick={() => onSelect(stage)}
          className="crm-control crm-tab flex min-h-11 shrink-0 items-center gap-2 px-3 text-sm font-semibold aria-pressed:border-transparent! aria-pressed:[background:var(--crm-nav-background)]! aria-pressed:text-white">
          {stage.name}
          <span className="tabular-nums opacity-80">{counts.get(stage.id) ?? 0}</span>
          {late > 0 && <span className="size-2 rounded-full bg-[var(--crm-overdue-mark)]" title={`Просрочено: ${late}`}>
            <span className="sr-only">, просрочено: {late}</span>
          </span>}
        </button>;
      })}
    </div>
  </nav>;
}
