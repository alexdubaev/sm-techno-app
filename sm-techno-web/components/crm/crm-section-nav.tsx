'use client';

import { Boxes, FileText, Users } from 'lucide-react';
import Link from 'next/link';

import { useAuth } from '@/components/auth-provider';
import { withCompanyContext } from '@/lib/company-context';

const sections = [
  { id: 'clients', path: '/crm?view=clients', label: 'Клиенты', icon: Users },
  { id: 'requests', path: '/requests', label: 'Заявки', icon: FileText },
  { id: 'supply', path: '/supply', label: 'Снабжение', icon: Boxes },
] as const;

export function CrmSectionNav({ active, className = '' }: {
  active?: (typeof sections)[number]['id'];
  className?: string;
}) {
  const { company, companyId } = useAuth();
  if (!company || !companyId) return null;
  const visible = sections.filter(({ id }) =>
    id === 'supply' ? company.role === 'admin' || company.role === 'supplier' : company.role !== 'supplier'
  );
  return <nav className={`flex flex-wrap gap-1.5 md:gap-2 ${className}`} aria-label="Разделы CRM">
    {visible.map(({ id, path, label, icon: Icon }) => <Link key={id}
      href={withCompanyContext(path, companyId)} aria-current={active === id ? 'page' : undefined}
      className={`app-action-button ${active === id ? '' : 'app-action-button--secondary'} min-h-11 flex-1 gap-1.5 px-1 text-xs min-[370px]:text-sm md:flex-none md:px-4`}>
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      {label}
    </Link>)}
  </nav>;
}
