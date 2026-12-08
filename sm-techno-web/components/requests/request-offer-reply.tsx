'use client';

import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Dialog, DialogClose, DialogOverlay, DialogPopup, DialogPortal, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useUiTheme } from '@/hooks/use-ui-theme';
import { validMailLaunchUrl } from '@/lib/mail';
import { requestErrorMessage, requestsApi, requestUi } from './request-api';

type Launch = { ticket: string; launchUrl: string };
type FrameStatus = 'opening' | 'open' | 'pending' | 'denied';

function ReplyFrame({ companyId, requestId, offerId, onSent }: {
  companyId: string; requestId: number; offerId: number; onSent: () => void;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const targetOrigin = useRef('');
  const targetName = useId();
  const theme = useUiTheme();
  const [status, setStatus] = useState<FrameStatus>('opening');
  const [error, setError] = useState('');
  const recorded = useEffectEvent(onSent);
  const syncTheme = useEffectEvent(() => {
    if (targetOrigin.current) iframe.current?.contentWindow?.postMessage({ type: 'sm-techno-mail-theme', theme }, targetOrigin.current);
  });

  useEffect(() => {
    const controller = new AbortController();
    const fail = (message: string) => {
      controller.abort();
      window.clearTimeout(timeout);
      setError(message);
      setStatus('denied');
    };
    const timeout = window.setTimeout(() => fail('Веб-почта не загрузилась. Закройте окно и откройте ответ заново.'), 20_000);
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== targetOrigin.current || event.source !== iframe.current?.contentWindow
          || event.data?.type !== 'sm-techno-mail' || controller.signal.aborted) return;
      if (event.data.status === 'ready') {
        window.clearTimeout(timeout);
        setStatus((previous) => previous === 'opening' ? 'open' : previous);
        syncTheme();
      } else if (event.data.status === 'denied') {
        fail(typeof event.data.detail === 'string' ? event.data.detail : 'Доступ к исходному ящику или сессии CRM изменился.');
      } else if (event.data.status === 'reply-sent') {
        recorded();
      } else if (event.data.status === 'reply-pending') {
        setStatus('pending');
      }
    };
    window.addEventListener('message', onMessage);
    void Promise.resolve().then(() => {
      // A discarded render must not request a ticket and revoke the live reply lease.
      if (controller.signal.aborted) return;
      return requestsApi<Launch>(`/${requestId}/offers/${offerId}/reply`, 'POST', undefined, controller.signal, companyId);
    }).then((grant) => {
        if (!grant || controller.signal.aborted || !iframe.current) return;
        const { ticket, launchUrl } = grant;
        const launch = validMailLaunchUrl(launchUrl);
        if (!launch || !/^[A-Za-z0-9_-]{32,128}$/.test(ticket)) {
          fail('Не удалось открыть ответ в веб-почте.');
          return;
        }
        targetOrigin.current = launch.origin;
        const form = document.createElement('form');
        form.hidden = true;
        form.method = 'POST';
        form.target = targetName;
        form.action = launch.url;
        const field = document.createElement('input');
        field.name = 'crm_ticket';
        field.type = 'hidden';
        field.value = ticket;
        form.append(field);
        document.body.append(form);
        try {
          form.submit();
        } finally {
          field.value = '';
          form.remove();
        }
      })
      .catch((cause) => { if (!controller.signal.aborted) fail(requestErrorMessage(cause)); });
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
      window.removeEventListener('message', onMessage);
    };
  }, [companyId, offerId, requestId, targetName]);

  useEffect(() => { syncTheme(); }, [theme]);

  return <div className="relative min-h-0 flex-1">
    {status === 'opening' && <output className="absolute inset-0 grid place-items-center p-4 text-center text-sm">Открываем ответ и прикладываем КП…</output>}
    {status === 'denied' && <p role="alert" className="m-4 max-w-prose text-sm">{error}</p>}
    {status === 'pending' && <p role="alert" className="border-b border-[var(--border-color)] bg-[var(--panel-bg)] px-4 py-2 text-sm">
      Почтовый сервер принял письмо. CRM ещё не обновила историю. Проверьте папку «Отправленные» перед повтором.
    </p>}
    <iframe ref={iframe} name={targetName} title="Ответ клиенту в веб-почте" referrerPolicy="no-referrer"
      sandbox="allow-downloads allow-forms allow-popups allow-same-origin allow-scripts"
      className="block h-full w-full border-0" hidden={status === 'denied'}
      style={status === 'opening' ? { visibility: 'hidden' } : undefined} />
  </div>;
}

export function RequestOfferReply({ companyId, requestId, offerId, onSent }: {
  companyId: string; requestId: number; offerId: number; onSent: () => void;
}) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen} disablePointerDismissal>
    <DialogTrigger className={requestUi.button}>Ответить клиенту с КП</DialogTrigger>
    <DialogPortal>
      <DialogOverlay />
      <DialogPopup className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-[var(--panel-bg)] text-[var(--text-primary)] outline-none sm:inset-4 sm:mx-auto sm:max-w-5xl sm:rounded-xl sm:border sm:border-[var(--border-color)]">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-color)] px-4 py-2">
          <DialogTitle>Ответ клиенту с КП</DialogTitle>
          <DialogClose aria-label="Закрыть ответ" className="crm-control flex size-11 shrink-0 items-center justify-center">
            <X className="size-5" aria-hidden="true" />
          </DialogClose>
        </header>
        {open && <ReplyFrame companyId={companyId} requestId={requestId} offerId={offerId} onSent={() => {
          onSent();
          setOpen(false);
        }} />}
      </DialogPopup>
    </DialogPortal>
  </Dialog>;
}
