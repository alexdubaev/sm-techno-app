'use client';

// «Проверка перед счётом»: согласованное против текущего, общий остаток / склад / подтверждённая доступность,
// источник и дата. Блок только показывает данные: ничего не пишет и счёт не создаёт.
import Link from 'next/link';
import { forwardRef } from 'react';

import { formatQty } from '@/components/offers/acceptance-sheet';
import { formatOfferMoney } from '@/components/offers/offer-journal-cards';
import { formatMoscowDateTime } from '@/components/offers/offer-status';
import { withCompanyNavigation } from '@/lib/company-context';
import type { InvoiceCheck, InvoiceCheckFlag } from '@/lib/types';

export const CHECK_FLAG_LABELS: Record<InvoiceCheckFlag, string> = {
  price_changed: 'Цена изменилась',
  warehouse_missing: 'Склад недоступен',
  qty_short: 'Не хватает на складе',
  no_data: 'Нет данных',
};

const qty = (value: number | null) => (value === null ? 'нет данных' : formatQty(value));
const money = (value: number | null) => (value === null ? 'нет данных' : formatOfferMoney(value));

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0">
    <dt className="text-xs text-[var(--text-secondary)]">{label}</dt>
    <dd className="min-w-0 break-words text-sm font-medium tabular-nums">{value}</dd>
  </div>;
}

type Props = {
  check: InvoiceCheck | null;
  open: boolean;
  onToggle: () => void;
  /** СМ ТЕХНО: есть страница «Работа со счётом». SIRNICE: маршрута счёта нет. */
  hasInvoiceRoute: boolean;
  companyId?: string;
};

export const InvoiceCheckBlock = forwardRef<HTMLElement, Props>(function InvoiceCheckBlock(
  { check, open, onToggle, hasInvoiceRoute, companyId }, ref,
) {
  return <section ref={ref} id="invoice-check" aria-labelledby="invoice-check-title" className="crm-panel grid min-w-0 scroll-mt-3 gap-2 p-3">
    <h2 id="invoice-check-title" className="text-sm font-bold">
      <button type="button" aria-expanded={open} aria-controls="invoice-check-body" onClick={onToggle}
        className="flex min-h-11 w-full items-center justify-between gap-2 text-left">
        <span>Проверка перед счётом</span>
        <span aria-hidden className="text-xs font-normal text-[var(--text-secondary)]">{open ? 'Свернуть' : 'Открыть'}</span>
      </button>
    </h2>
    {open && <div id="invoice-check-body" className="grid min-w-0 gap-3">
      {!check
        ? <p className="text-sm">Проверка появится после записи согласия клиента.</p>
        : <>
          <p className="text-xs text-[var(--text-secondary)]">
            Данные только для чтения: остатки и резервы приложения, ответ снабжения. Проверка от {formatMoscowDateTime(check.generatedAt, { year: true })}. Остаток не резервируется, в 1С ничего не пишется.
          </p>
          <ul className="grid gap-2">
            {check.lines.map((line) => {
              const flags = line.flags;
              return <li key={line.offerLineId} data-flags={line.flags.join(' ')} className="crm-panel grid min-w-0 gap-2 p-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <strong className="min-w-0 break-words text-sm">{line.name}</strong>
                  {flags.map((flag) => <span key={flag}
                    className="crm-badge crm-badge--waiting inline-flex min-h-6 items-center rounded-full px-2 py-0.5 text-xs font-semibold">
                    {CHECK_FLAG_LABELS[flag]}
                  </span>)}
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
                  <Fact label="Согласовано, кол-во" value={formatQty(line.qtyAccepted)} />
                  <Fact label="Согласованная цена" value={money(line.agreedPriceVat)} />
                  <Fact label="Текущая цена склада" value={money(line.currentPriceVat)} />
                  <Fact label="Склад КП" value={line.warehouseName || 'не указан'} />
                  <Fact label="Остаток выбранного склада" value={qty(line.warehouseQty)} />
                  <Fact label="Резерв приложения" value={qty(line.appReservedQty)} />
                  <Fact label="Общий остаток по складам" value={qty(line.totalStockQty)} />
                  <Fact label="Подтверждённая доступность"
                    value={line.confirmed === 'supply_answer'
                      ? `Ответ снабжения${line.supplyDeliveryTime ? `: ${line.supplyDeliveryTime}` : ''}`
                      : 'Нужна проверка'} />
                </dl>
                <p className="min-w-0 break-words text-xs text-[var(--text-secondary)]">
                  Источник: {line.source}{line.sourceUpdatedAt ? `, обновлено ${formatMoscowDateTime(line.sourceUpdatedAt)}` : ', дата обновления неизвестна'}
                </p>
              </li>;
            })}
          </ul>
        </>}
      {hasInvoiceRoute
        ? <div className="grid gap-1">
          <Link className="app-action-button app-action-button--wrap min-h-11 w-full px-3 py-2 sm:w-fit app-action-button--secondary"
            href={withCompanyNavigation('/work-with-invoice', companyId)}>Открыть «Работу со счётом»</Link>
          <p className="text-xs text-[var(--text-secondary)]">Обычный переход: строки и цены в счёт не переносятся, их нужно ввести там.</p>
        </div>
        : <p className="text-sm">В этой компании маршрута счёта в приложении нет. Согласие и проверка здесь фиксируются, счёт выставляется вне приложения.</p>}
    </div>}
  </section>;
});
