'use client';

import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { SettingsFeedback } from '@/components/settings/shared/settings-feedback';
import { SettingsShell } from '@/components/settings/shared/settings-shell';
import { LEGACY_COMPANY_ID, withCompanyContext } from '@/lib/company-context';
import { SettingsAccessDenied } from '../settings-access';
import { CompanyMembers } from './company-members';
import { CreateCompany } from './create-company';
import { fieldClass } from './company-fields';

export default function CompaniesPage() {
  const { companies, companyId, isOwner, refreshCompanies } = useAuth();
  const manageable = companies.filter((item) => isOwner || item.role === 'admin' || item.role === 'observer');
  const [selected, setSelected] = useState(companyId ?? '');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState('');
  const company = manageable.find((item) => item.id === selected) ?? manageable[0];
  const canCreateManager = companies.some((item) => item.id === LEGACY_COMPANY_ID && item.role === 'admin');

  if (!company && !isOwner) return <AppShell><SettingsAccessDenied /></AppShell>;

  return (
    <AppShell>
      <SettingsShell title="Компании" backHref={withCompanyContext('/settings', companyId)}
        actions={isOwner && !creating && (
          <button type="button" className="app-action-button min-h-11" onClick={() => setCreating(true)}>Добавить компанию</button>
        )}>
        <div className="space-y-6 text-[var(--text-primary)]">
          <SettingsFeedback tone="success" message={created && `Компания «${created}» создана.`} />
          {creating ? (
            <CreateCompany onCancel={() => setCreating(false)} onCreated={(createdCompany) => {
              setCreating(false);
              setCreated(createdCompany.name);
              setSelected(createdCompany.id);
              void refreshCompanies();
            }} />
          ) : company && (
            <>
              <label className="grid max-w-sm gap-1 text-sm font-medium">
                {company.role === 'observer' ? 'Компания' : 'Компания для управления'}
                <select className={fieldClass} value={company.id} onChange={(event) => setSelected(event.target.value)}>
                  {manageable.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <CompanyMembers key={company.id} company={company} isOwner={isOwner} activeCompanyId={companyId} canCreateManager={canCreateManager} />
            </>
          )}
        </div>
      </SettingsShell>
    </AppShell>
  );
}
