'use client';

// КП заявки: список созданных КП (номер, «Создано»/«Отправлено», сумма, дата, автор) и кнопка «Создать КП».
// Сам редактор КП открывается на /commercial-offers/new?request=ID. У снабженца блока нет.
import Link from 'next/link';
import { useState } from 'react';
import { withCompanyNavigation } from '@/lib/company-context';
import { requestUi } from './request-api';
import { formatRubles, offerStatusLabel, type RequestOffers } from './request-lines-api';
import { useRequestData } from './use-request-data';
import { supplyDate } from '@/components/supply/supply-api';
import { RequestOfferReply } from './request-offer-reply';

const { button, panel, link } = requestUi;

const blockers = {
  archived: 'Заявка в архиве.', read_only: 'Создавать КП может создатель заявки или администратор.',
  no_client_access: 'Нет доступа к карточке клиента заявки — КП создать нельзя.',
  client_archived: 'Клиент заявки в архиве. Восстановите его, чтобы создать КП.',
} as const;

export function RequestOffersPanel({ requestId, companyId, refreshKey = '', onBindClient, onOfferSent }: {
  requestId: number; companyId: string; refreshKey?: string;
  /** Привязать клиента к заявке: без клиента КП создать нельзя. */
  onBindClient?: () => void;
  onOfferSent?: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [sentOffer, setSentOffer] = useState<number>();
  const result = useRequestData<RequestOffers>(
    `/api/requests/${requestId}/offers?v=${encodeURIComponent(refreshKey)}`, revision, { keepPrevious: true },
  );
  const data = result?.data;
  return <section aria-label="КП заявки" className={`${panel} grid min-w-0 gap-3 p-3`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Коммерческие предложения</h3>
      {data?.can_create && <div className="flex flex-wrap gap-2">
        {data.supply_excel && <Link className={`${button} justify-center`}
          href={withCompanyNavigation(`/commercial-offers/new?request=${requestId}&source=supply-excel`, companyId)}>
          Черновик КП из Excel
        </Link>}
        <Link className={`${button} justify-center`} href={withCompanyNavigation(`/commercial-offers/new?request=${requestId}`, companyId)}>
          Создать КП
        </Link>
      </div>}
      {data?.create_blocker === 'no_client' && onBindClient && <button type="button" className={button} onClick={onBindClient}>
        Привязать клиента
      </button>}
    </div>
    {!data && !result?.error && <output className="text-sm">Загружаем КП…</output>}
    {result?.error && !data && <p role="alert" className="text-sm text-red-600">{result.error}</p>}
    {data?.create_blocker === 'no_client' && <p className="text-sm text-[var(--text-secondary)]">Привяжите клиента к заявке, чтобы создать КП.</p>}
    {data?.create_blocker && data.create_blocker !== 'no_client' && <p className="text-sm text-[var(--text-secondary)]">{blockers[data.create_blocker]}</p>}
    {data && !data.offers.length && <p className="text-sm text-[var(--text-secondary)]">КП по заявке ещё нет.</p>}
    {!!data?.offers.length && <ul className="grid gap-2">
      {data.offers.map((offer) => <li key={offer.id} className="crm-control grid min-w-0 gap-1 p-3 text-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <strong className="[overflow-wrap:anywhere]">{offer.can_open
            ? <Link className={link} href={withCompanyNavigation(`/commercial-offers/${offer.id}`, companyId)}>{offer.number}</Link>
            : offer.number}</strong>
          <span className="crm-badge crm-badge--neutral inline-flex min-h-6 items-center rounded-full px-2 py-0.5 text-xs font-semibold">
            {offerStatusLabel(offer)}
          </span>
        </div>
        <p className="text-xs text-[var(--text-secondary)]">
          {formatRubles(offer.total_amount)} · позиций: {offer.line_count} · <time>{supplyDate(offer.created_at)}</time>
          {offer.created_by_name && ` · ${offer.created_by_name}`}
        </p>
        {offer.mail_reply && <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
          {offer.mail_reply.can_launch && !result?.stale
            ? <RequestOfferReply companyId={companyId} requestId={requestId} offerId={offer.id} onSent={() => {
              setSentOffer(offer.id);
              setRevision((value) => value + 1);
              onOfferSent?.();
            }} />
            : <p className="text-sm text-[var(--text-secondary)]">{offer.mail_reply.detail}</p>}
          {sentOffer === offer.id && <output className="text-sm">КП отправлено клиенту.</output>}
        </div>}
      </li>)}
    </ul>}
  </section>;
}
