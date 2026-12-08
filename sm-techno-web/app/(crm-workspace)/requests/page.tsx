import { Suspense } from 'react';
import { IncomingMailPilotLink } from '@/components/incoming-mail/incoming-mail-pilot-link';
import { RequestsWorkspace } from '@/components/requests/requests-workspace';

export default function RequestsPage() {
  return (
    <Suspense fallback={<output>Загрузка заявок…</output>}>
      <RequestsWorkspace draftsAction={<IncomingMailPilotLink target="drafts" />} />
    </Suspense>
  );
}
