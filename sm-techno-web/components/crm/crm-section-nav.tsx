'use client';

import { Boxes, FileText, Home, Mail, Users } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useId } from 'react';

import { useAuth } from '@/components/auth-provider';
import { withCompanyContext } from '@/lib/company-context';
import { CrmCountBadge, MailUnreadBadge } from '@/components/crm/mail-unread-badge';
import { useCrmSectionCounts } from '@/components/crm/use-crm-section-counts';
import { IncomingMailToolbarSlot } from '@/components/incoming-mail/incoming-mail-toolbar';

const sections = [
  { id: 'home', path: '/crm', label: 'Главная', icon: Home },
  { id: 'clients', path: '/crm?view=clients', label: 'Клиенты', icon: Users },
  { id: 'requests', path: '/requests', label: 'Заявки', icon: FileText },
  { id: 'supply', path: '/supply', label: 'Снабжение', icon: Boxes },
  { id: 'mail', path: '/crm/mail', label: 'Почта', icon: Mail },
] as const;

const countLabels = {
  requests: 'Непрочитанных ответов снабжения',
  supply: 'Заявок без ответа',
};

export function CrmSectionNav() {
  const { company, companyId, companies, selectCompany, user } = useAuth();
  const pathname = usePathname();
  const params = useSearchParams();
  const badgeId = useId();
  const counts = useCrmSectionCounts(companyId, user?.id, company?.role);
  const area = pathname.split('/')[1];
  const onMail = pathname === '/crm/mail';
  const clients = area === 'crm' && !onMail && (params.has('client') || params.has('documents') || params.get('view') === 'clients');
  const home = area === 'crm' && !onMail && !clients;
  const active = onMail ? 'mail' : clients ? 'clients' : home ? 'home' : area;
  if (!company || !companyId) return null;
  const visible = sections.filter(({ id }) =>
    id === 'supply' ? company.role === 'admin' || company.role === 'supplier' : id === 'mail' ? ['admin', 'manager', 'user'].includes(company.role) : company.role !== 'supplier'
  );
  // Полоса из одной вкладки (снабженец) ничего не переключает — не показываем.
  if (visible.length < 2) return null;
  const withDraftToolbar = pathname === '/requests/incoming-mail';
  return <nav className={`app-segmented crm-section-nav mb-3 w-full ${withDraftToolbar ? 'flex-wrap' : 'md:flex-wrap'}`} aria-label="Разделы CRM">
    {visible.map(({ id, path, label, icon: Icon }) => {
      const count = id === 'requests' || id === 'supply' ? counts[id] ?? 0 : 0;
      const description = (id === 'requests' || id === 'supply') && count > 0 ? `${countLabels[id]}: ${count}` : undefined;
      const descriptionId = description ? `${badgeId}-${id}` : undefined;
      return <Link key={id}
        href={withCompanyContext(path, companyId)} aria-current={active === id ? 'page' : undefined}
        prefetch={false}
        aria-describedby={descriptionId}
        title={description}
        className="app-segmented__item crm-section-link gap-1.5 md:flex-none">
        <Icon className="hidden size-4 shrink-0 md:block" aria-hidden="true" />
        <span className="crm-section-label">{label}</span>
        {id === 'mail' && <MailUnreadBadge />}
        {description && <><CrmCountBadge aria-hidden="true">{count}</CrmCountBadge><span id={descriptionId} hidden>{description}</span></>}
      </Link>;
    })}
    {companies?.length > 1 && selectCompany ? <label className="crm-company-switch ml-auto hidden items-center gap-2 pl-2 text-xs font-medium text-[var(--text-secondary)] md:flex">
      Компания
      <select className="min-h-10 max-w-56 rounded-lg border border-[var(--border-color)] bg-[var(--panel-muted)] px-2 text-base text-[var(--text-primary)]"
        value={companyId} onChange={(event) => selectCompany(event.target.value)}>
        {companies.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label> : null}
    {withDraftToolbar ? <IncomingMailToolbarSlot /> : null}
  </nav>;
}
