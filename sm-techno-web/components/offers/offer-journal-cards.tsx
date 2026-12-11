'use client';

// Журнал КП на телефоне: карточки вместо широкой таблицы. Подписи стадий и следующего шага — из offer-status.ts.
import Link from 'next/link';

import { formatMoscowDateTime, offerNextStep, offerStageView } from '@/components/offers/offer-status';
import type { StatusTone } from '@/components/requests/request-status';
import { withCompanyNavigation } from '@/lib/company-context';
import type { CommercialOffer } from '@/lib/types';

const toneClass: Record<StatusTone, string> = {
  neutral: 'crm-badge--neutral',
  waiting: 'crm-badge--waiting',
  progress: 'crm-badge--progress',
  ready: 'crm-badge--ready',
  muted: 'crm-badge--muted',
};

export function OfferStageBadge({ offer }: { offer: CommercialOffer }) {
  const view = offerStageView(offer);
  return <span data-stage={view.stage}
    className={`crm-badge ${toneClass[view.tone]} inline-flex min-h-6 max-w-full items-center rounded-full px-2 py-0.5 text-xs font-semibold`}>
    <span className="truncate">{view.label}</span>
  </span>;
}

export function offerRequestLabel(offer: Pick<CommercialOffer, 'requestId' | 'requestNumber'>) {
  return offer.requestNumber || (offer.requestId ? `№${offer.requestId}` : '');
}

export function formatOfferMoney(value: number) {
  return new Intl.NumberFormat('ru-RU', {
    currency: 'RUB', maximumFractionDigits: 2, minimumFractionDigits: 2, style: 'currency',
  }).format(Number.isFinite(value) ? value : 0);
}

const action = 'crm-control inline-flex min-h-11 items-center justify-center px-3 text-sm font-semibold';

export function OfferJournalCards({ offers, companyId, onDownload }: {
  offers: CommercialOffer[];
  companyId: string | null | undefined;
  onDownload: (offerId: number) => void;
}) {
  return <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2" aria-label="КП">
    {offers.map((offer) => <li key={offer.id} data-offer-id={offer.id}
      className="crm-panel crm-card grid min-w-0 gap-2 p-3">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <span className="min-w-0 break-words text-sm font-semibold">{offer.clientName || 'Клиент не указан'}</span>
        <OfferStageBadge offer={offer} />
      </div>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Link href={withCompanyNavigation(`/commercial-offers/${offer.id}`)} className="inline-flex min-h-11 min-w-0 items-center break-words text-sm font-bold underline">
          {offer.number}
        </Link>
        <span className="text-sm font-semibold tabular-nums">{formatOfferMoney(offer.totalAmount)}</span>
      </div>
      <p className="min-w-0 break-words text-xs text-[var(--text-secondary)]">
        Следующий шаг: <span className="font-semibold text-[var(--text-primary)]">{offerNextStep(offer)}</span>
      </p>
      <p className="text-xs text-[var(--text-secondary)]">Создано {formatMoscowDateTime(offer.createdAt, { year: true })}</p>
      <div className="flex flex-wrap gap-2">
        <Link href={withCompanyNavigation(`/commercial-offers/${offer.id}`)} className={action}>Открыть КП</Link>
        {offer.requestId ? <Link href={withCompanyNavigation(`/requests?request=${offer.requestId}`, companyId)} className={action}>
          Заявка {offerRequestLabel(offer)}
        </Link> : null}
        <button type="button" className={action} onClick={() => onDownload(offer.id)}>Excel</button>
      </div>
    </li>)}
  </ul>;
}
