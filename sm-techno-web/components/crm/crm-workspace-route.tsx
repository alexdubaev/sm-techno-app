'use client';

import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useSyncExternalStore } from 'react';

import { useAuth } from '@/components/auth-provider';
import { CrmWorkspace } from '@/components/crm-workspace';
import { CrmSectionNav } from '@/components/crm/crm-section-nav';
import { MobileCrmHome } from '@/components/crm/mobile/mobile-crm-home';
import { withCompanyContext } from '@/lib/company-context';

// Keep in step with the existing mobile CRM workspace breakpoint.
const mobileQuery = '(max-width: 767px)';
function subscribe(callback: () => void) {
  const media = window.matchMedia(mobileQuery);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}
const getMobile = () => window.matchMedia(mobileQuery).matches;
const getServerMobile = () => null;
const loading = <output>Загрузка CRM…</output>;

function CrmRouteContent() {
  const { companyId, user } = useAuth();
  const params = useSearchParams();
  const mobile = useSyncExternalStore(subscribe, getMobile, getServerMobile);
  if (mobile === null || !params) return loading;
  const clientDetail = params.has('documents') || params.has('client');
  if (!mobile) return <div className="crm-request-ui">
    <CrmSectionNav active="clients" className="mx-auto mb-3 max-w-[1500px]" />
    <CrmWorkspace />
  </div>;
  if (clientDetail || !companyId) return <CrmWorkspace />;
  if (params.get('view') === 'clients') return <div className="crm-request-ui">
    <Link href={withCompanyContext('/crm', companyId)}
      className="app-action-button app-action-button--secondary mb-2 gap-2">
      <ArrowLeft className="size-4" aria-hidden="true" /> Требуют внимания
    </Link>
    <CrmWorkspace />
  </div>;
  return <MobileCrmHome key={`${companyId}:${user.id}`} companyId={companyId} />;
}

export function CrmWorkspaceRoute() {
  return <Suspense fallback={loading}><CrmRouteContent /></Suspense>;
}
