import { Suspense, type ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { CrmSectionNav } from '@/components/crm/crm-section-nav';
import { MailInboxHost } from '@/components/crm/mail-workspace';

export default function CrmLayout({ children }: { children: ReactNode }) {
  return <AppShell>
    <div className="crm-request-ui crm-layout w-full min-w-0">
      <Suspense fallback={<div className="mb-3 h-14" aria-hidden="true" />}>
        <CrmSectionNav />
      </Suspense>
      {children}
      <MailInboxHost />
    </div>
  </AppShell>;
}
