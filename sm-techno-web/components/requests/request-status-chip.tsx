import { Clock } from 'lucide-react';
import type { DueView, StatusTone, StatusView } from './request-status';

// Единственные визуальные чипы статуса снабжения и срока ответа. Оформление — в app/crm-surfaces.css.

const toneClass: Record<StatusTone, string> = {
  neutral: 'crm-badge--neutral',
  waiting: 'crm-badge--waiting',
  progress: 'crm-badge--progress',
  ready: 'crm-badge--ready',
  muted: 'crm-badge--muted',
};

const dueClass = { overdue: 'crm-badge--overdue', soon: 'crm-badge--due', normal: 'crm-badge--neutral' } as const;

const chip = 'crm-badge inline-flex min-h-6 max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold';

export function RequestStatusChip({ view, className = '' }: { view: StatusView; className?: string }) {
  return (
    <span className={`${chip} ${toneClass[view.tone]} ${className}`} data-status={view.key}>
      <span className="truncate">{view.label}</span>
    </span>
  );
}

export function DueBadge({ view, className = '' }: { view: DueView; className?: string }) {
  if (!view) return null;
  return (
    <span className={`${chip} ${dueClass[view.tone]} ${className}`} title={view.title} data-due={view.tone}>
      <Clock aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{view.label}</span>
      <span className="sr-only">. {view.title}</span>
    </span>
  );
}
