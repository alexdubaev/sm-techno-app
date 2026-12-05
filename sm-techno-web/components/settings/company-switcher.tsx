'use client';

import Link from 'next/link';
import { useAuth } from '@/components/auth-provider';
import { withCompanyContext } from '@/lib/company-context';

export function CompanySwitcher({ className = "" }: { className?: string } = {}) {
  const { company, companies, isAdmin, isObserver, isOwner, selectCompany } = useAuth();
  if (!company) return null;

  return (
    <div className={`flex min-w-0 flex-wrap items-end gap-x-4 gap-y-2 ${className}`}>
      <label className="grid min-w-0 gap-1 text-sm font-medium text-[var(--text-primary)]">
        Компания
        <select
          className="min-h-11 w-full min-w-0 max-w-72 rounded-xl border border-[var(--border-color)] bg-[var(--panel-muted)] px-3 text-sm text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-yellow)]"
          value={company.id}
          onChange={(event) => selectCompany(event.target.value)}
        >
          {companies.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      {(isOwner || isAdmin || isObserver) && (
        <Link className="app-action-button app-action-button--secondary min-h-11" href={withCompanyContext('/settings/companies', company.id)} prefetch={false}>
          Компании
        </Link>
      )}
    </div>
  );
}
