'use client';

import { Boxes, FileText, ListChecks, Mail, Users } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useId } from 'react';
import { useMobileRequestViewport } from '@/components/requests/mobile-request-header';

import { useAuth } from '@/components/auth-provider';
import { withCompanyContext } from '@/lib/company-context';
import { CrmCountBadge, MailUnreadBadge } from '@/components/crm/mail-unread-badge';
import { useCrmSectionCounts } from '@/components/crm/use-crm-section-counts';

const sections = [
  { id: 'clients', path: '/crm?view=clients', label: 'Клиенты', icon: Users },
  { id: 'requests', path: '/requests', label: 'Заявки', icon: FileText },
  { id: 'supply', path: '/supply', label: 'Снабжение', icon: Boxes },
  { id: 'actions', path: '/crm/actions', label: 'Требует действия', icon: ListChecks },
  { id: 'mail', path: '/crm/mail', label: 'Почта', icon: Mail },
] as const;

const countLabels = {
  requests: 'Непрочитанных ответов снабжения',
  supply: 'Заявок без ответа',
  actions: 'Требуют действия',
};

export function CrmSectionNav() {
  const { company, companyId, user } = useAuth();
  const pathname = usePathname();
  const params = useSearchParams();
  const mobile = useMobileRequestViewport();
  const badgeId = useId();
  const counts = useCrmSectionCounts(companyId, user?.id, company?.role, pathname);
  const area = pathname.split('/')[1];
  const onActions = pathname === '/crm/actions';
  const onMail = pathname === '/crm/mail';
  const clients = area === 'crm' && !onActions && !onMail && (mobile === false || params.has('client') || params.has('documents') || params.get('view') === 'clients');
  // Телефонная главная /crm («Требуют внимания») не совпадает ни с одним разделом — ничего не подсвечено.
  const active = onMail ? 'mail' : onActions ? 'actions' : clients ? 'clients' : area;
  if (!company || !companyId) return null;
  const visible = sections.filter(({ id }) =>
    id === 'supply' ? company.role === 'admin' || company.role === 'supplier' : id === 'mail' ? ['admin', 'manager', 'user'].includes(company.role) : company.role !== 'supplier'
  );
  // Полоса из одной вкладки (снабженец) ничего не переключает — не показываем.
  if (visible.length < 2) return null;
  return <nav className="app-segmented crm-section-nav mb-3 w-full md:flex-wrap" aria-label="Разделы CRM">
    {visible.map(({ id, path, label, icon: Icon }) => {
      const count = id === 'mail' || id === 'clients' ? 0 : counts[id] ?? 0;
      const description = id !== 'mail' && id !== 'clients' && count > 0 ? `${countLabels[id]}: ${count}` : undefined;
      const descriptionId = description ? `${badgeId}-${id}` : undefined;
      return <Link key={id}
        href={withCompanyContext(path, companyId)} aria-current={active === id ? 'page' : undefined}
        aria-describedby={descriptionId}
        title={description}
        className="app-segmented__item crm-section-link gap-1.5 md:flex-none">
        <Icon className="hidden size-4 shrink-0 md:block" aria-hidden="true" />
        {id === 'actions' ? <>
          <span className="crm-section-label md:hidden" aria-hidden="true">Действия</span>
          <span className="sr-only md:not-sr-only">{label}</span>
        </> : <span className="crm-section-label">{label}</span>}
        {id === 'mail' && <MailUnreadBadge />}
        {description && <><CrmCountBadge aria-hidden="true">{count}</CrmCountBadge><span id={descriptionId} hidden>{description}</span></>}
      </Link>;
    })}
  </nav>;
}
