'use client';

// Цепочка «заявка → согласие → счёт → оплата» на карточке КП и статус оплаты по PaymentStatus.
import Link from 'next/link';
import type { ReactNode } from 'react';

import { formatQty } from '@/components/offers/acceptance-sheet';
import { formatOfferMoney } from '@/components/offers/offer-journal-cards';
import { formatMoscowDateTime } from '@/components/offers/offer-status';
import type { OfferAcceptance, PaymentState, PaymentStatus } from '@/lib/types';

export const PAYMENT_STATE_LABELS: Record<PaymentState, string> = {
  unverified: 'Не сверено',
  expected: 'Ожидается оплата',
  partial: 'Оплачено частично',
  reconciled: 'Оплачено, сверено',
};

const stateBadge: Record<PaymentState, string> = {
  unverified: 'crm-badge--muted',
  expected: 'crm-badge--waiting',
  partial: 'crm-badge--progress',
  reconciled: 'crm-badge--ready',
};

/** Статус оплаты: состояние, суммы, источник и несопоставленные поступления. «Не сверено» — не 0 и не «не оплачено». */
export function PaymentStatusView({ payment }: { payment: PaymentStatus }) {
  const amounts = [
    payment.expectedAmount !== null ? `Ожидается ${formatOfferMoney(payment.expectedAmount)}` : '',
    payment.paidAmount !== null ? `Получено ${formatOfferMoney(payment.paidAmount)}` : '',
  ].filter(Boolean).join(' · ');
  return <div className="grid min-w-0 gap-1" data-payment-state={payment.state}>
    <span className={`crm-badge ${stateBadge[payment.state]} inline-flex min-h-6 w-fit max-w-full items-center rounded-full px-2 py-0.5 text-xs font-semibold`}>
      {PAYMENT_STATE_LABELS[payment.state]}
    </span>
    {amounts && <span className="text-xs tabular-nums">{amounts}</span>}
    {payment.reason && <span className="min-w-0 break-words text-xs text-[var(--text-secondary)]">{payment.reason}</span>}
    {payment.source && <span className="min-w-0 break-words text-xs text-[var(--text-secondary)]">Источник: {payment.source}</span>}
    {payment.unmatchedReceipts.length > 0 && <div className="grid gap-1">
      <span className="text-xs font-semibold">Несопоставленные поступления</span>
      <ul className="grid gap-1">
        {payment.unmatchedReceipts.map((receipt, index) => <li key={`${receipt.date}-${index}`}
          className="min-w-0 break-words text-xs tabular-nums">
          {formatOfferMoney(receipt.amount)} · {receipt.date || 'без даты'}{receipt.purpose ? ` · ${receipt.purpose}` : ''}
        </li>)}
      </ul>
    </div>}
  </div>;
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  return <li className="crm-panel grid min-w-0 gap-1 p-3">
    <span className="text-xs font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">{title}</span>
    {children}
  </li>;
}

type ChainProps = {
  requestHref: string | null;
  requestLabel: string;
  acceptance: OfferAcceptance | null;
  payment: PaymentStatus | null;
  /** Кнопки управления согласием (записать/отменить), если они доступны. */
  actions?: ReactNode;
};

export function OfferChain({ requestHref, requestLabel, acceptance, payment, actions }: ChainProps) {
  return <section aria-labelledby="offer-chain" className="crm-panel grid min-w-0 gap-2 p-3">
    <h2 id="offer-chain" className="text-sm font-bold">Цепочка</h2>
    <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <Step title="Заявка">
        {requestHref
          ? <Link href={requestHref} className="min-w-0 break-words text-sm font-semibold underline">{requestLabel}</Link>
          : <span className="text-sm">Без заявки</span>}
      </Step>
      <Step title="Согласие">
        {acceptance ? <>
          <span className="text-sm font-semibold">{formatMoscowDateTime(acceptance.acceptedAt, { year: true })}</span>
          <span className="min-w-0 break-words text-xs text-[var(--text-secondary)]">
            {acceptance.actorName || 'автор не указан'} · {acceptance.lineCount} из {acceptance.offerLineCount} строк
          </span>
          <span className="text-xs tabular-nums">Сумма согласованного: {formatOfferMoney(acceptance.totalAccepted)}</span>
          {acceptance.note && <span className="min-w-0 break-words text-xs text-[var(--text-secondary)]">{acceptance.note}</span>}
        </> : <span className="text-sm">Согласия нет</span>}
      </Step>
      <Step title="Счёт"><span className="text-sm">Счёт: не связан</span></Step>
      <Step title="Оплата">
        {payment ? <PaymentStatusView payment={payment} /> : <span className="text-sm text-[var(--text-secondary)]">Загружаем…</span>}
      </Step>
    </ol>
    {acceptance && <details className="text-sm">
      <summary className="cursor-pointer font-semibold">Согласованные строки ({acceptance.lineCount})</summary>
      <ul className="mt-2 grid gap-1">
        {acceptance.lines.map((line) => <li key={line.offerLineId} className="min-w-0 break-words text-xs tabular-nums">
          {line.rowNo}. {line.name}: {formatQty(line.qtyAccepted)} из {formatQty(line.qtyOffered)}
          {line.priceVat !== null ? ` · ${formatOfferMoney(line.priceVat)}` : ''}{line.warehouseName ? ` · ${line.warehouseName}` : ''}
        </li>)}
      </ul>
    </details>}
    {actions}
  </section>;
}
