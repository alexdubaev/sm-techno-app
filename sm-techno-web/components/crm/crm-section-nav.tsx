'use client';

import { Boxes, FileText, ListChecks, Mail, Users } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useMobileRequestViewport } from '@/components/requests/mobile-request-header';

import { useAuth } from '@/components/auth-provider';
import { withCompanyContext } from '@/lib/company-context';
import { MailUnreadBadge } from '@/components/crm/mail-unread-badge';

const sections = [
  { id: 'clients', path: '/crm?view=clients', label: 'Клиенты', icon: Users },
  { id: 'requests', path: '/requests', label: 'Заявки', icon: FileText },
  { id: 'supply', path: '/supply', label: 'Снабжение', icon: Boxes },
  { id: 'actions', path: '/crm/actions', label: 'Требует действия', icon: ListChecks },
  { id: 'mail', path: '/crm/mail', label: 'Почта', icon: Mail },
] as const;

export function CrmSectionNav() {
  const { company, companyId } = useAuth();
  const pathname = usePathname();
  const params = useSearchParams();
  const mobile = useMobileRequestViewport();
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
  return <nav className="crm-panel mb-3 flex flex-wrap gap-1.5 p-2 md:gap-2" aria-label="Разделы CRM">
    {visible.map(({ id, path, label, icon: Icon }) => <Link key={id}
      href={withCompanyContext(path, companyId)} aria-current={active === id ? 'page' : undefined}
      className={`app-action-button ${active === id ? '' : 'app-action-button--secondary'} min-h-11 flex-1 gap-1.5 px-1 text-xs min-[370px]:text-sm md:flex-none md:px-4`}>
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      {label}{id === 'mail' && <MailUnreadBadge />}
    </Link>)}
  </nav>;
}
