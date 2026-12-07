'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { useAuth } from '@/components/auth-provider';
import { CrmWorkspace } from '@/components/crm-workspace';
import { MobileCrmHome } from '@/components/crm/mobile/mobile-crm-home';

const loading = <output>Загрузка CRM…</output>;

function CrmRouteContent() {
  const { companyId, user } = useAuth();
  const params = useSearchParams();
  if (!params) return loading;
  const clientDetail = params.has('documents') || params.has('client');
  if (clientDetail || params.get('view') === 'clients' || !companyId) return <CrmWorkspace />;
  return <MobileCrmHome key={`${companyId}:${user.id}`} companyId={companyId} />;
}

export function CrmWorkspaceRoute() {
  return <Suspense fallback={loading}><CrmRouteContent /></Suspense>;
}
