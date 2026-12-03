import { Suspense } from 'react';
import { RequestsWorkspace } from '@/components/requests/requests-workspace';

export default function RequestsPage() {
  return <Suspense fallback={<output>Загрузка заявок…</output>}><RequestsWorkspace /></Suspense>;
}
