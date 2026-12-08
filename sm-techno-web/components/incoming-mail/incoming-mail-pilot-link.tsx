'use client';

import Link from 'next/link';
import { ChevronRight, Mail } from 'lucide-react';

import { withCompanyContext } from '@/lib/company-context';
import { incomingMailApi } from '@/lib/incoming-mail-api';
import { usePilotRead, usePilotScope } from './incoming-mail-data';

export function IncomingMailPilotLink({ target }: { target: 'settings' | 'drafts' }) {
  const scope = usePilotScope();
  if (!scope) return null;
  return target === 'settings'
    ? <PilotSettingsLink key={scope.key} companyId={scope.companyId} />
    : <PilotDraftLink key={scope.key} companyId={scope.companyId} />;
}

function PilotSettingsLink({ companyId }: { companyId: string }) {
  const settings = usePilotRead(companyId, incomingMailApi.settings);
  if (!settings.data || settings.accessDenied) return null;
  return (
    <Link
      href={withCompanyContext('/settings/incoming-mail', companyId)}
      className="app-surface mb-6 flex min-h-12 items-center gap-3 rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] hover:border-[var(--text-secondary)]"
    >
      <Mail size={18} aria-hidden="true" />
      <span className="flex-1">Обработка входящих писем</span>
      <ChevronRight size={16} aria-hidden="true" />
    </Link>
  );
}

function PilotDraftLink({ companyId }: { companyId: string }) {
  const queue = usePilotRead(companyId, incomingMailApi.list, { poll: true });
  if (!queue.data || queue.accessDenied) return null;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <Link
        href={withCompanyContext('/requests/incoming-mail', companyId)}
        className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border-color)] bg-[var(--panel-bg)] px-3 text-sm font-medium text-[var(--text-primary)] hover:bg-muted/50 md:min-h-9"
      >
        <Mail size={16} aria-hidden="true" />
        Почтовые черновики
      </Link>
      <PendingDraftCount count={queue.data.stats.pending} />
    </div>
  );
}

export function PendingDraftCount({ count }: { count?: number }) {
  if (count === undefined) return null;
  return (
    <output className="inline-flex items-baseline gap-1.5 text-xs text-muted-foreground">
      Подготовлена заявка <span className="font-semibold tabular-nums text-foreground">{count}</span>
    </output>
  );
}
