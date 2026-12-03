import Link from 'next/link';
import { Building2, CircleCheck, Clock, MessageCircle, UserRound } from 'lucide-react';
import type { DragEventHandler, HTMLAttributes, ReactNode } from 'react';
import { supplyDate } from '@/components/supply/supply-api';
import type { RequestRecord } from './request-board';

type Column = {
  id: number;
  name: string;
  count: number;
  cards: ReactNode;
  dropState?: 'ready' | 'active';
  dropHandlers: Pick<HTMLAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'>;
};

const stageMarkers = ['bg-slate-500', 'bg-blue-500', 'bg-emerald-500', 'bg-violet-500'];

export function RequestKanban({ columns, loading }: { columns: Column[]; loading: boolean }) {
  return <section aria-label="Доска заявок" className="hidden min-w-0 md:grid">
    {loading && <output className="crm-panel p-4 text-sm">Загрузка заявок…</output>}
    <div className="grid auto-cols-[minmax(16rem,1fr)] grid-flow-col gap-3 overflow-x-auto px-1 pb-3 pt-1">
      {columns.map(({ id, name, count, cards, dropState, dropHandlers }, index) => <section key={id}
        aria-labelledby={`request-kanban-stage-${id}`}
        className={`min-h-[min(60vh,38rem)] min-w-0 rounded-[20px] border border-[var(--crm-edge)] p-2.5
          shadow-[var(--crm-shadow)] [background:var(--crm-inset)]
          ${dropState === 'active' ? 'crm-drop-active' : dropState === 'ready' ? 'crm-drop-ready' : ''}`}
        {...dropHandlers}>
        <div className="crm-control flex min-h-11 items-center gap-2.5 px-3 py-2">
          <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${stageMarkers[index % stageMarkers.length]}`} />
          <h2 id={`request-kanban-stage-${id}`} className="min-w-0 flex-1 text-[15px] font-bold [overflow-wrap:anywhere]">{name}</h2>
          <span aria-label={`Заявок: ${count}`} className="crm-badge rounded-full px-2 py-0.5 text-xs font-semibold">{count}</span>
        </div>
        {count > 0
          ? <ul className="mt-2.5 grid gap-2.5">{cards}</ul>
          : !loading && <p className="px-3 py-4 text-sm text-[var(--text-secondary)]">Нет заявок</p>}
      </section>)}
    </div>
  </section>;
}

export function KanbanRequestCard({ request, href, onDragStart, onDragEnd }: {
  request: RequestRecord; href: string; onDragStart?: DragEventHandler<HTMLAnchorElement>; onDragEnd: () => void;
}) {
  const unread = request.unread_count ?? 0;
  const title = request.title || request.contact_name;
  return <li className="min-w-0">
    <Link href={href} scroll={false} draggable={Boolean(onDragStart)} onDragStart={onDragStart} onDragEnd={onDragEnd}
      className={`crm-control crm-card relative grid min-w-0 gap-2 overflow-hidden py-3 pl-3.5 pr-2.5 text-sm
        before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-r before:bg-[var(--brand-yellow)]
        ${onDragStart ? 'cursor-grab active:cursor-grabbing' : ''}`}>
      <span className="flex items-start justify-between gap-2">
        <strong className="min-w-0 text-[15px] leading-snug [overflow-wrap:anywhere]">№{request.id} · {title}</strong>
        {unread > 0 && <span aria-label={`Непрочитанные · ${unread}`}
          className="crm-badge inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold">
          <MessageCircle size={13} aria-hidden="true" /> {unread}
        </span>}
      </span>
      {(request.client_name || request.contact_name) && <span className="flex items-start gap-2 [overflow-wrap:anywhere]">
        <Building2 size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="min-w-0">{request.client_name || request.contact_name}</span>
      </span>}
      {request.creator_name && <span className="flex items-start gap-2 text-xs text-[var(--text-secondary)] [overflow-wrap:anywhere]">
        <UserRound size={15} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0">{request.creator_name}</span>
      </span>}
      {request.supply_status === 'answered' ? <span className="crm-badge crm-badge--ready inline-flex w-fit items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold">
        <CircleCheck size={14} aria-hidden="true" className="shrink-0" /> Ответ готов
      </span> : request.due_at && <span className="crm-badge crm-badge--due inline-flex w-fit items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold">
        <Clock size={14} aria-hidden="true" className="shrink-0" /> Ответ до <time dateTime={request.due_at}>{supplyDate(request.due_at)}</time>
      </span>}
    </Link>
  </li>;
}
