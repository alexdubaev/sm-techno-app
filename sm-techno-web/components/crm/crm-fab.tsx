'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';

type CrmFabProps = { href?: string; onClick?: () => void; label: string; icon?: ReactNode };

/** Плавающая кнопка основного действия: только на телефоне (< 48rem), над нижним доком. */
export function CrmFab({ href, onClick, label, icon }: CrmFabProps) {
  const content = (
    <>
      {icon ?? <Plus aria-hidden className="size-5" />}
      <span>{label}</span>
    </>
  );
  return <div className="crm-fab-footer">
    {href ? (
      <Link href={href} prefetch={false} className="crm-fab" onClick={onClick}>{content}</Link>
    ) : (
      <button type="button" className="crm-fab" onClick={onClick}>{content}</button>
    )}
  </div>;
}
