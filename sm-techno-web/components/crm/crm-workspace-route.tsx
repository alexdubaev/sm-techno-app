'use client';

import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { useAuth } from '@/components/auth-provider';
import { CrmWorkspace } from '@/components/crm-workspace';
import { useMobileRequestViewport } from '@/components/requests/mobile-request-header';
import { MobileCrmHome } from '@/components/crm/mobile/mobile-crm-home';
import { withCompanyContext } from '@/lib/company-context';

const loading = <output>Загрузка CRM…</output>;

function CrmRouteContent() {
  const { companyId, user } = useAuth();
  const params = useSearchParams();
  const mobile = useMobileRequestViewport();
  if (mobile === null || !params) return loading;
  const clientDetail = params.has('documents') || params.has('client');
  if (!mobile || clientDetail || !companyId) return <CrmWorkspace />;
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
