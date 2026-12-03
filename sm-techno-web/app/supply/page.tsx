import { Suspense } from 'react';
import { AppShell } from '@/components/app-shell';
import { SupplyWorkspace } from '@/components/supply/supply-workspace';

export default async function SupplyPage({ searchParams }: {
  searchParams: Promise<{ request?: string | string[] }>;
}) {
  const { request } = await searchParams;
  const requestId = typeof request === 'string' && /^[1-9]\d*$/.test(request) && Number.isSafeInteger(Number(request))
    ? Number(request)
    : undefined;
  return <AppShell><Suspense fallback={<output>Загрузка заявок…</output>}><SupplyWorkspace requestId={requestId} /></Suspense></AppShell>;
}
