import type { ReactNode } from 'react';

export const mobileCrmViewportClass =
  'min-h-dvh bg-[#F7F9FC] px-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-[var(--text-primary)]';

export function MobileCrmListLayout({ header, controls, children }: {
  header: ReactNode;
  controls?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div data-mobile-crm-list="">
      {header}
      {controls}
      {children}
    </div>
  );
}

export function MobileCrmCardStack({ children }: { children: ReactNode }) {
  return <div className="mt-3 grid gap-3">{children}</div>;
}
