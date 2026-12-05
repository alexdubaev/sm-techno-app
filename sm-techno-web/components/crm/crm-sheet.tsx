'use client';

import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { useMobileRequestViewport } from '@/components/requests/mobile-request-header';

type CrmSheetProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'auto' | 'full';
  closeDisabled?: boolean;
};

/**
 * Шторка CRM в стекле: снизу на телефоне (< 48rem), панелью справа на десктопе.
 * Esc и нажатие на фон закрывают, фокус удерживается внутри (Dialog из components/ui).
 * Попап рендерится в портал вне .crm-request-ui, поэтому несёт этот класс сам.
 */
export function CrmSheet({ open, onClose, title, children, footer, size = 'auto', closeDisabled = false }: CrmSheetProps) {
  const mobile = useMobileRequestViewport();
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent
        side={mobile ? 'bottom' : 'right'}
        showCloseButton={false}
        className="crm-request-ui crm-sheet"
        data-size={size}
      >
        <div className="crm-sheet__header">
          <span aria-hidden className="crm-sheet__grip" />
          <SheetTitle className="crm-sheet__title">{title}</SheetTitle>
          <SheetClose
            aria-label="Закрыть"
            disabled={closeDisabled}
            className="crm-control inline-flex size-11 shrink-0 items-center justify-center"
          >
            <X aria-hidden className="size-5" />
          </SheetClose>
        </div>
        <div className="crm-sheet__body">{children}</div>
        {footer ? <div className="crm-sheet__footer">{footer}</div> : null}
      </SheetContent>
    </Sheet>
  );
}
