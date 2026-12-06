'use client';

// Согласие, цепочка и проверка перед счётом на карточке КП. Состояние берётся с сервера (`/acceptance`),
// после записи или отмены согласия карточка перечитывается через onChanged.
import { useEffect, useRef, useState } from 'react';

import { AcceptanceSheet } from '@/components/offers/acceptance-sheet';
import { InvoiceCheckBlock } from '@/components/offers/invoice-check';
import { OfferChain } from '@/components/offers/offer-chain';
import { requestErrorMessage, requestUi } from '@/components/requests/request-api';
import { fetchOfferAcceptance, revokeOfferAcceptance } from '@/lib/api';
import type { CommercialOffer, CommercialOfferLine, OfferAcceptanceState } from '@/lib/types';

const SETTLE_MS = 1500;
const USER_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Прокрутить к элементу и повторять прокрутку, пока меняется высота страницы (не дольше SETTLE_MS).
 * Прокрутка мгновенная: плавную («Классическая» тема) обрывает изменение высоты страницы во время анимации.
 */
function keepInView(element: HTMLElement): () => void {
  let frame = 0;
  const scroll = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => element.scrollIntoView?.({ block: 'start', behavior: 'instant' }));
  };
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scroll);
  const stop = () => {
    observer?.disconnect();
    window.clearTimeout(timer);
    for (const name of USER_INPUT) window.removeEventListener(name, stop);
  };
  const timer = window.setTimeout(stop, SETTLE_MS);
  for (const name of USER_INPUT) window.addEventListener(name, stop, { passive: true });
  observer?.observe(document.body);
  scroll();
  return () => {
    stop();
    cancelAnimationFrame(frame);
  };
}

type Props = {
  offer: CommercialOffer;
  lines: CommercialOfferLine[];
  canWrite: boolean;
  companyId?: string;
  /** `?check=1`: блок проверки открыт и прокручен в видимую область. */
  checkRequested: boolean;
  hasInvoiceRoute: boolean;
  requestHref: string | null;
  requestLabel: string;
  onChanged: (message: string) => void;
};

export function OfferAcceptancePanel({
  offer, lines, canWrite, companyId, checkRequested, hasInvoiceRoute, requestHref, requestLabel, onChanged,
}: Props) {
  const [state, setState] = useState<OfferAcceptanceState | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [checkOpen, setCheckOpen] = useState(checkRequested);
  const checkRef = useRef<HTMLElement>(null);
  const scrolled = useRef(false);
  const revokeLock = useRef(false);

  // Перечитываем при смене КП и при смене его стадии или времени правки (после действий на карточке).
  useEffect(() => {
    let cancelled = false;
    fetchOfferAcceptance(offer.id, companyId).then(
      (next) => { if (!cancelled) { setState(next); setLoadError(''); } },
      (failure: unknown) => { if (!cancelled) setLoadError(requestErrorMessage(failure)); },
    );
    return () => { cancelled = true; };
  }, [offer.id, offer.stage, offer.updatedAt, companyId]);

  // Прокрутка к блоку проверки один раз, когда он открыт и данные пришли. Блок удерживается в видимой области,
  // пока страница досраивается после асинхронной загрузки, и до первого действия пользователя.
  useEffect(() => {
    if (!checkRequested || !checkOpen || !state || scrolled.current || !checkRef.current) return;
    scrolled.current = true;
    return keepInView(checkRef.current);
  }, [checkRequested, checkOpen, state]);

  async function revoke() {
    const acceptance = state?.acceptance;
    if (!acceptance || revokeLock.current) return;
    revokeLock.current = true;
    setRevoking(true);
    setError('');
    try {
      setState(await revokeOfferAcceptance(offer.id, acceptance.id, companyId));
      setConfirmRevoke(false);
      onChanged('Согласие отменено.');
    } catch (failure) {
      setError(requestErrorMessage(failure));
    } finally {
      revokeLock.current = false;
      setRevoking(false);
    }
  }

  const acceptance = state?.acceptance ?? null;
  const button = `${requestUi.button} w-full sm:w-auto`;
  const primary = `${requestUi.primary} w-full sm:w-auto`;
  const stage = offer.stage;
  const canAccept = canWrite && stage === 'sent' && !acceptance;
  const draftHint = canWrite && stage === 'draft';

  const actions = <div className="grid gap-2">
    {canAccept && <div className="flex flex-wrap gap-2">
      <button type="button" className={primary} onClick={() => setSheet(true)}>Клиент согласился</button>
    </div>}
    {draftHint && <div className="grid gap-1">
      <button type="button" className={button} disabled aria-describedby="accept-draft-hint">Клиент согласился</button>
      <p id="accept-draft-hint" className="text-xs text-[var(--text-secondary)]">Сначала отметьте отправку.</p>
    </div>}
    {canWrite && acceptance && !confirmRevoke && <div className="flex flex-wrap gap-2">
      <button type="button" className={button} onClick={() => setConfirmRevoke(true)}>Отменить согласие</button>
    </div>}
    {canWrite && acceptance && confirmRevoke && <fieldset aria-label="Подтверждение отмены согласия" className="grid gap-2 border-0 p-0">
      <p className="text-sm">Отменить согласие клиента? КП вернётся в «Отправлено», после этого можно записать новое согласие.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={requestUi.danger} disabled={revoking} onClick={() => void revoke()}>
          {revoking ? 'Отменяем…' : 'Да, отменить согласие'}
        </button>
        <button type="button" className={button} disabled={revoking} onClick={() => setConfirmRevoke(false)}>Не отменять</button>
      </div>
    </fieldset>}
    {error && <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text)]">{error}</p>}
    {loadError && <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text)]">{loadError}</p>}
  </div>;

  return <>
    <OfferChain requestHref={requestHref} requestLabel={requestLabel} acceptance={acceptance}
      payment={state?.payment ?? null} actions={actions} />
    <InvoiceCheckBlock ref={checkRef} check={state?.check ?? null} open={checkOpen}
      onToggle={() => setCheckOpen((value) => !value)} hasInvoiceRoute={hasInvoiceRoute} companyId={companyId} />
    <AcceptanceSheet open={sheet} onClose={() => setSheet(false)} offerId={offer.id} offerNumber={offer.number}
      lines={lines} companyId={companyId}
      onDone={(next) => { setState(next); onChanged('Согласие клиента записано.'); }} />
  </>;
}
