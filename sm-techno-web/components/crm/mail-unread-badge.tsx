'use client';

import { useEffect, useState, type ComponentProps } from 'react';
import { usePathname } from 'next/navigation';
import { ApiRequestError } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { MAIL_CHANGED_EVENT, mailRequest, type MailUnread } from '@/lib/mail';

type DisplayCount = { companyId: string; userId: number; accountId: string | null; count: number | null; stale: boolean };
const storageKey = (companyId: string, userId: number) => `sm-techno-mail-unread:${companyId}:${userId}`;

export function CrmCountBadge(props: ComponentProps<'span'>) {
  return <span {...props} className="crm-section-counter inline-flex min-w-4 shrink-0 items-center justify-center rounded-full bg-[var(--brand-yellow)] px-0.5 text-[10px] font-bold leading-tight text-[#07162E] md:min-w-5 md:px-1.5 md:py-0.5 md:text-[11px]" />;
}

export function MailUnreadBadge() {
  const { companyId, user } = useAuth();
  const [display, setDisplay] = useState<DisplayCount | null>(null);
  // Пока открыт раздел почты, счётчик знает сама почта: бейдж не опрашивает backend.
  const pathname = usePathname();
  const inMail = pathname === '/crm/mail' || Boolean(pathname?.startsWith('/crm/mail/'));
  useEffect(() => {
    if (!companyId || !user?.id || inMail) return;
    const currentCompany = companyId;
    const currentUser = user.id;
    const key = storageKey(currentCompany, currentUser);
    let active = true;
    let controller: AbortController | null = null;
    let currentAccountId: string | null = null;
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(key);
    const update = async () => {
      if (!active || document.visibilityState !== 'visible') return;
      controller?.abort();
      controller = new AbortController();
      const requestController = controller;
      try {
        const result = await mailRequest<MailUnread>('/unread', currentCompany, { signal: requestController.signal });
        if (!active || requestController.signal.aborted) return;
        if (result.status === 'unconfigured' || !result.accountId) {
          currentAccountId = null;
          setDisplay(null);
          channel?.postMessage(null);
          return;
        }
        if (currentAccountId !== result.accountId) {
          currentAccountId = result.accountId;
          setDisplay(null);
        }
        if (result.status === 'ok' && typeof result.count === 'number') {
          if (result.count > 0) {
            const next = { companyId: currentCompany, userId: currentUser, accountId: result.accountId, count: result.count, stale: false };
            currentAccountId = result.accountId;
            setDisplay(next);
            channel?.postMessage(next);
          } else {
            setDisplay(null);
            channel?.postMessage(null);
          }
        } else {
          setDisplay((previous) => previous?.accountId === result.accountId
            ? { ...previous, stale: true }
              : { companyId: currentCompany, userId: currentUser, accountId: result.accountId, count: null, stale: true });
        }
      } catch (error) {
        if (active && !requestController.signal.aborted) {
          if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403)) {
            currentAccountId = null;
            setDisplay(null);
            channel?.postMessage(null);
            return;
          }
          setDisplay((previous) => previous && previous.accountId === currentAccountId
            ? { ...previous, stale: true }
            : { companyId: currentCompany, userId: currentUser, accountId: currentAccountId, count: null, stale: true });
        }
      }
    };
    const onBroadcast = (event: MessageEvent<DisplayCount | null>) => {
      const next = event.data;
      if (!next || next.companyId === currentCompany && next.userId === currentUser) setDisplay(next);
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') void update(); };
    const timer = window.setInterval(() => void update(), 15_000);
    window.addEventListener('focus', onVisibility);
    document.addEventListener('visibilitychange', onVisibility);
    channel?.addEventListener('message', onBroadcast);
    window.addEventListener(MAIL_CHANGED_EVENT, onVisibility);
    void update();
    return () => {
      active = false;
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisibility);
      document.removeEventListener('visibilitychange', onVisibility);
      channel?.removeEventListener('message', onBroadcast);
      channel?.close();
      window.removeEventListener(MAIL_CHANGED_EVENT, onVisibility);
    };
  }, [companyId, user?.id, inMail]);

  if (!companyId || !user?.id || !display || display.companyId !== companyId || display.userId !== user.id) return null;
  return <CrmCountBadge aria-label={display.stale ? display.count === null ? 'Связь с почтой недоступна' : `Непрочитанных писем: ${display.count}, данные устарели` : `Непрочитанных писем: ${display.count}`}
    title={display.stale ? 'Не удалось обновить счётчик' : undefined}>
    {display.stale ? display.count === null ? '!' : `${display.count} ·` : display.count}
  </CrmCountBadge>;
}
