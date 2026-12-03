import { Suspense } from 'react';
import { AppShell } from '@/components/app-shell';
import { RequestsWorkspace } from '@/components/requests/requests-workspace';

export default function RequestsPage() {
  return <AppShell><Suspense fallback={<output>Загрузка заявок…</output>}><RequestsWorkspace /></Suspense></AppShell>;
}
