'use client';

import Link from 'next/link';

import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { SettingsShell } from '@/components/settings/shared/settings-shell';
import { withCompanyContext } from '@/lib/company-context';

export default function IncomingMailSettingsPage() {
  const { company, companyId } = useAuth();
  const canManage = company?.role === 'admin';
  const path = company?.isLegacy ? '/settings/users' : '/settings/companies';

  return (
    <AppShell>
      <SettingsShell title="Обработка входящих писем" backHref={withCompanyContext('/settings', companyId)}>
        {canManage ? (
          <div className="space-y-3">
            <p className="text-sm text-[var(--text-secondary)]">Переключатели обработки находятся в карточках сотрудников.</p>
            <Link className="app-action-button app-action-button--secondary inline-flex min-h-11 items-center"
              href={withCompanyContext(path, companyId)}>
              {company?.isLegacy ? 'Открыть пользователей' : 'Открыть сотрудников компании'}
            </Link>
          </div>
        ) : (
          <p className="text-sm text-[var(--text-secondary)]">Настройку меняет администратор компании.</p>
        )}
      </SettingsShell>
    </AppShell>
  );
}
