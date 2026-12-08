'use client';

import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { IncomingMailPilotSettings } from '@/components/incoming-mail/incoming-mail-settings';
import { SettingsShell } from '@/components/settings/shared/settings-shell';
import { withCompanyContext } from '@/lib/company-context';

export default function IncomingMailSettingsPage() {
  const { companyId } = useAuth();

  return (
    <AppShell>
      <SettingsShell title="Обработка входящих писем" backHref={withCompanyContext('/settings', companyId)}>
        <IncomingMailPilotSettings />
      </SettingsShell>
    </AppShell>
  );
}
