'use client';

import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { OneCSettings } from '@/components/settings/onec/onec-settings';
import {
  fetchOrganizations,
  fetchSystemSettings,
  saveSystemSettings,
  testOneCAccess,
} from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';
import { SettingsAccessDenied } from '../settings-access';

const testSavedOneCConnection = () => testOneCAccess();

export default function OneCSettingsPage() {
  const { isAdmin, isObserver, company, companyId } = useAuth();
  const disconnected = company?.capabilities?.onec === false;

  return (
    <AppShell>
      {isAdmin || isObserver ? (
        <OneCSettings
          loadSettings={fetchSystemSettings}
          readOnly={isObserver || disconnected}
          disconnected={disconnected}
          backHref={withCompanyContext('/settings', companyId ?? null)}
          loadOrganizations={fetchOrganizations}
          saveSettings={saveSystemSettings}
          testConnection={testSavedOneCConnection}
        />
      ) : (
        <SettingsAccessDenied />
      )}
    </AppShell>
  );
}
