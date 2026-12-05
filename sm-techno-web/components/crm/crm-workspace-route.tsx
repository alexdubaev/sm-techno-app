'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { useAuth } from '@/components/auth-provider';
import { CrmWorkspace } from '@/components/crm-workspace';
import { useMobileRequestViewport } from '@/components/requests/mobile-request-header';
import { MobileCrmHome } from '@/components/crm/mobile/mobile-crm-home';

const loading = <output>Загрузка CRM…</output>;

function CrmRouteContent() {
  const { companyId, user } = useAuth();
  const params = useSearchParams();
  const mobile = useMobileRequestViewport();
  if (mobile === null || !params) return loading;
  const clientDetail = params.has('documents') || params.has('client');
  if (!mobile || clientDetail || !companyId) return <CrmWorkspace />;
  if (params.get('view') === 'clients') return <CrmWorkspace />;
  return <MobileCrmHome key={`${companyId}:${user.id}`} companyId={companyId} />;
}

export function CrmWorkspaceRoute() {
  return <Suspense fallback={loading}><CrmRouteContent /></Suspense>;
}
