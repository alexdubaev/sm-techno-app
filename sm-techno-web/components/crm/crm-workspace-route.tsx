'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { useAuth } from '@/components/auth-provider';
import { CrmWorkspace } from '@/components/crm-workspace';
import { CrmHome } from '@/components/crm/home/crm-home';
import { MobileCrmHome } from '@/components/crm/mobile/mobile-crm-home';

const loading = <output>Загрузка CRM…</output>;

function CrmRouteContent() {
  const { companyId, user } = useAuth();
  const params = useSearchParams();
  if (!params) return loading;
  const clientDetail = params.has('documents') || params.has('client');
  if (clientDetail || params.get('view') === 'clients' || !companyId) return <CrmWorkspace />;
  const key = `${companyId}:${user.id}`;
  // Полная очередь `queue=all` остаётся прежним экраном с фильтрами; сводная главная — только без неё.
  if (params.get('queue') === 'all') return <MobileCrmHome key={key} companyId={companyId} />;
  return <CrmHome key={key} companyId={companyId} />;
}

export function CrmWorkspaceRoute() {
  return <Suspense fallback={loading}><CrmRouteContent /></Suspense>;
}
