'use client';

import Link from 'next/link';
import { ChevronRight, Mail } from 'lucide-react';

import { withCompanyContext } from '@/lib/company-context';
import { incomingMailApi } from '@/lib/incoming-mail-api';
import { preparedNotice, usePilotRead, usePilotScope } from './incoming-mail-data';

export function IncomingMailPilotLink({ target }: { target: 'settings' | 'drafts' }) {
  const scope = usePilotScope();
  return scope ? (
    <AuthorizedPilotLink key={scope.key} companyId={scope.companyId} target={target} />
  ) : null;
}

function AuthorizedPilotLink({ companyId, target }: { companyId: string; target: 'settings' | 'drafts' }) {
  const settings = usePilotRead(companyId, incomingMailApi.settings);
  const activated = Boolean(settings.data) && !settings.accessDenied;
  const queue = usePilotRead(companyId, incomingMailApi.list, { active: activated && target === 'drafts', poll: true });

  if (!activated || queue.accessDenied) return null;
  if (target === 'settings') return (
    <Link
      href={withCompanyContext('/settings/incoming-mail', companyId)}
      className="app-surface mb-6 flex min-h-12 items-center gap-3 rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] hover:border-[var(--text-secondary)]"
    >
      <Mail size={18} aria-hidden="true" />
      <span className="flex-1">Обработка входящих писем</span>
      <ChevronRight size={16} aria-hidden="true" />
    </Link>
  );
  const pending = queue.data?.drafts.find((draft) => draft.status === 'review');

  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
      <Link
        href={withCompanyContext('/requests/incoming-mail', companyId)}
        className="app-surface flex min-h-11 items-center gap-2 rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] px-3 text-sm font-medium text-[var(--text-primary)] hover:border-[var(--text-secondary)]"
      >
        <Mail size={16} aria-hidden="true" />
        Почтовые черновики
      </Link>
      <output className="text-sm text-[var(--text-secondary)]">
        {pending ? preparedNotice(pending.newClient) : null}
      </output>
    </div>
  );
}
