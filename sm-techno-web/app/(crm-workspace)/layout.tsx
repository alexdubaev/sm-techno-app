import { Suspense, type ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { CrmSectionNav } from '@/components/crm/crm-section-nav';

export default function CrmLayout({ children }: { children: ReactNode }) {
  return <AppShell>
    <div className="crm-request-ui crm-layout mx-auto w-full max-w-[1500px]">
      <Suspense fallback={<div className="mb-3 h-14" aria-hidden="true" />}>
        <CrmSectionNav />
      </Suspense>
      {children}
    </div>
  </AppShell>;
}
