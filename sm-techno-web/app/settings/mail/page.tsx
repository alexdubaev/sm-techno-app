'use client';

import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { MailScreen } from '@/components/crm/mail-workspace';
import { SettingsShell } from '@/components/settings/shared/settings-shell';
import { withCompanyContext } from '@/lib/company-context';

export default function MailSettingsPage() {
  const { companyId } = useAuth();

  return <AppShell>
    <SettingsShell title="Почта" backHref={withCompanyContext('/settings', companyId)}>
      <MailScreen mode="settings" />
    </SettingsShell>
  </AppShell>;
}
