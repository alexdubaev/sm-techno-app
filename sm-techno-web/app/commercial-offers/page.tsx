"use client";

import { Table } from "@/components/ui/table";
import Link from "next/link";
import { withCompanyNavigation } from '@/lib/company-context';

import { useEffect, useMemo, useState } from "react";

import { AppShell } from "@/components/app-shell";
import { useAuth } from "@/components/auth-provider";
import {
  OfferJournalCards,
  OfferStageBadge,
  formatOfferMoney as formatMoney,
  offerRequestLabel as requestLabel,
} from "@/components/offers/offer-journal-cards";
import { formatMoscowDateTime, offerNextStep, offerStageView, type OfferStage } from "@/components/offers/offer-status";
import { useMobileRequestViewport } from "@/components/requests/mobile-request-header";
import {
  ResizableTableHeader,
  useResizableColumns,
  type ResizableColumnConfig,
} from "@/components/resizable-table";
import { deleteCommercialOffer, downloadCommercialOfferFile, fetchCommercialOffers } from "@/lib/api";
import type { CommercialOffer } from "@/lib/types";

const OFFERS_TABLE_COLUMNS: ResizableColumnConfig[] = [
  { key: "number", width: 132, minWidth: 104, maxWidth: 190 },
  { key: "request", width: 112, minWidth: 92, maxWidth: 170 },
  { key: "date", width: 98, minWidth: 86, maxWidth: 140 },
  { key: "client", width: 310, minWidth: 220, maxWidth: 520 },
  { key: "status", width: 110, minWidth: 92, maxWidth: 160 },
  { key: "next", width: 150, minWidth: 120, maxWidth: 240 },
  { key: "lines", width: 84, minWidth: 70, maxWidth: 120 },
  { key: "amount", width: 124, minWidth: 104, maxWidth: 180 },
  { key: "author", width: 156, minWidth: 120, maxWidth: 240 },
  { key: "created", width: 124, minWidth: 106, maxWidth: 180 },
  { key: "actions", width: 220, minWidth: 174, maxWidth: 280 },
];

const STAGE_FILTERS: { value: "all" | OfferStage; label: string }[] = [
  { value: "all", label: "Все" },
  { value: "draft", label: offerStageView({ stage: "draft" }).label },
  { value: "sent", label: offerStageView({ stage: "sent" }).label },
  { value: "accepted", label: offerStageView({ stage: "accepted" }).label },
  { value: "closed", label: "Закрыто" },
];

export default function CommercialOffersPage() {
  const { isAdmin, isObserver, companyId } = useAuth();
  const [offers, setOffers] = useState<CommercialOffer[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [deletingOfferId, setDeletingOfferId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stageFilter, setStageFilter] = useState<"all" | OfferStage>("all");
  const [query, setQuery] = useState("");
  const isMobile = useMobileRequestViewport() === true;
  const { containerRef, getWidth, onResizeStart, tableWidth } = useResizableColumns(
    "sm-techno-commercial-offers-table-widths-v3",
    OFFERS_TABLE_COLUMNS,
  );

  useEffect(() => {
    void loadOffers();
  }, []);

  const summary = useMemo(() => {
    const draft = offers.filter((offer) => offerStageView(offer).stage === "draft").length;
    const sent = offers.filter((offer) => ["sent", "accepted"].includes(offerStageView(offer).stage)).length;
    const amount = offers.reduce((sum, offer) => sum + offer.totalAmount, 0);
    return { total: offers.length, sent, draft, amount };
  }, [offers]);

  const visibleOffers = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return offers.filter((offer) => {
      if (stageFilter !== "all" && offerStageView(offer).stage !== stageFilter) return false;
      if (!needle) return true;
      return [offer.number, offer.clientName, offer.requestNumber ?? ""].some((value) => value.toLowerCase().includes(needle));
    });
  }, [offers, query, stageFilter]);

  async function loadOffers() {
    setIsLoading(true);
    setError(null);

    try {
      setOffers(await fetchCommercialOffers());
    } catch (requestError: unknown) {
      setError(getErrorMessage(requestError, "Не удалось загрузить журнал КП."));
    } finally {
      setIsLoading(false);
    }
  }

  async function handleDownload(offerId: number, kind: "source" | "output") {
    setError(null);
    try {
      await downloadCommercialOfferFile(offerId, kind);
    } catch (requestError: unknown) {
      setError(getErrorMessage(requestError, "Не удалось скачать файл КП."));
    }
  }

  async function handleDelete(offer: CommercialOffer) {
    const confirmed = window.confirm(`Удалить КП ${offer.number}? Это действие нельзя отменить.`);
    if (!confirmed) {
      return;
    }

    setDeletingOfferId(offer.id);
    setError(null);
    try {
      await deleteCommercialOffer(offer.id);
      setOffers((current) => current.filter((item) => item.id !== offer.id));
    } catch (requestError: unknown) {
      setError(getErrorMessage(requestError, "Не удалось удалить КП."));
    } finally {
      setDeletingOfferId(null);
    }
  }

  return (
    <AppShell>
      <div className="app-surface app-work-table-page flex flex-col gap-1.5 rounded-[14px] bg-white p-2 shadow-[0_10px_24px_rgba(7,22,46,0.06)]">
        <header className="flex flex-wrap items-start justify-between gap-1.5">
          <div>
            <h1 className="text-[17px] font-[650] leading-none tracking-[-0.04em] text-[var(--text-primary)]">
              Журнал КП
            </h1>
            <p className="mt-0.5 max-w-[64ch] text-[10px] leading-[14px] text-[var(--text-secondary)]">
              Коммерческие предложения создаются отдельно от счетов и не резервируют остатки.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <MetricChip label="Всего" value={String(summary.total)} />
            <MetricChip label="Черновики" value={String(summary.draft)} />
            <MetricChip label="Отправлено" value={String(summary.sent)} />
            <MetricChip label="Сумма" value={formatMoney(summary.amount)} />
            {!isObserver && <Link
              href={withCompanyNavigation("/commercial-offers/new")}
              className="app-action-button app-action-button--touch"
            >
              Создать КП
            </Link>}
            <button
              type="button"
              onClick={() => void loadOffers()}
              disabled={isLoading}
              className="app-action-button app-action-button--touch app-action-button--secondary"
            >
              {isLoading ? "Обновление..." : "Обновить"}
            </button>
          </div>
        </header>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <fieldset className="flex min-w-0 flex-wrap gap-1">
            <legend className="sr-only">Статус КП</legend>
            {STAGE_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                aria-pressed={stageFilter === filter.value}
                onClick={() => setStageFilter(filter.value)}
                className={`app-action-button app-action-button--touch ${stageFilter === filter.value ? "" : "app-action-button--secondary"}`}
              >
                {filter.label}
              </button>
            ))}
          </fieldset>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Поиск по номеру КП, клиенту или заявке"
            placeholder="Номер, клиент, заявка"
            className="h-11 min-w-0 flex-1 rounded-[10px] border border-[var(--border-color)] bg-white px-2.5 text-[12px] text-[var(--text-primary)] outline-none transition focus:border-[var(--brand-yellow)] sm:max-w-[320px]"
          />
        </div>

        {error ? (
          <div className="rounded-[10px] border border-[#F9D4D4] bg-[#FEF2F2] px-3 py-1.5 text-[10px] text-[var(--stock-empty)]">
            {error}
          </div>
        ) : null}

        <section className="app-work-table rounded-[14px] border border-[var(--border-color)] bg-[var(--page-bg)] p-1.5">
          <div className="app-work-table-viewport overflow-hidden rounded-[12px] border border-[var(--border-color)] bg-white">
            {offers.length === 0 && !isLoading ? (
              <div className="px-3 py-5 text-[11px] leading-4 text-[var(--text-secondary)]">
                Журнал пока пуст. Создайте КП из Excel или из черновика прайса.
              </div>
            ) : visibleOffers.length === 0 && !isLoading ? (
              <div className="px-3 py-5 text-[11px] leading-4 text-[var(--text-secondary)]">
                Нет КП по выбранным условиям.
              </div>
            ) : isMobile ? (
              <div className="p-1.5">
                <OfferJournalCards offers={visibleOffers} companyId={companyId} onDownload={(id) => void handleDownload(id, "output")} />
              </div>
            ) : (
              <div ref={containerRef} className="max-h-[calc(100dvh-8rem)] overflow-auto">
                <Table unstyled className="min-w-full table-fixed border-collapse" style={{ width: tableWidth }}>
                  <colgroup>
                    {OFFERS_TABLE_COLUMNS.map((column) => (
                      <col key={column.key} style={{ width: getWidth(column.key) }} />
                    ))}
                  </colgroup>
                  <thead className="sticky top-0 z-10 bg-[#FAFBFD] text-left text-[10px] text-[var(--text-secondary)]">
                    <tr>
                      <ResizableTableHeader columnKey="number" label="Номер" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                      <ResizableTableHeader columnKey="request" label="Заявка" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                      <ResizableTableHeader columnKey="date" label="Дата" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                      <ResizableTableHeader columnKey="client" label="Клиент" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                      <ResizableTableHeader columnKey="status" label="Статус" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                      <ResizableTableHeader columnKey="next" label="Следующий шаг" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                      <ResizableTableHeader columnKey="lines" label="Строк" onResizeStart={onResizeStart} className="px-3 py-2 text-right font-semibold" />
                      <ResizableTableHeader columnKey="amount" label="Сумма" onResizeStart={onResizeStart} className="px-3 py-2 text-right font-semibold" />
                      <ResizableTableHeader columnKey="author" label="Автор" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                      <ResizableTableHeader columnKey="created" label="Создано" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                      <ResizableTableHeader columnKey="actions" label="Действия" onResizeStart={onResizeStart} className="px-3 py-2 text-center font-semibold" />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleOffers.map((offer) => (
                      <tr key={offer.id} className="border-t border-[var(--border-color)] text-[10px] text-[var(--text-primary)]">
                        <td className="px-3 py-1.5 font-semibold tabular-nums">
                          <Link href={withCompanyNavigation(`/commercial-offers/${offer.id}`)} className="transition-colors hover:text-[var(--brand-dark)]">
                            {offer.number}
                          </Link>
                        </td>
                        <td className="px-3 py-1.5 tabular-nums">
                          {offer.requestId ? (
                            <Link href={withCompanyNavigation(`/requests?request=${offer.requestId}`, companyId)} className="font-semibold underline">
                              {requestLabel(offer)}
                            </Link>
                          ) : <span className="text-[var(--text-secondary)]">—</span>}
                        </td>
                        <td className="px-3 py-1.5 text-[var(--text-secondary)]">{formatShortDate(offer.offerDate)}</td>
                        <td className="px-3 py-1.5">
                          <div className="line-clamp-2 text-[11px] font-medium leading-[15px]">{offer.clientName || "-"}</div>
                          {offer.crmClientId ? <Link href={withCompanyNavigation(`/crm?documents=${offer.crmClientId}`)} className="text-[11px] underline">Документы клиента</Link> : null}
                          <div className="mt-0.5 text-[9px] text-[var(--text-secondary)]">
                            {offer.clientSource === "onec" ? "Клиент из 1С" : "Локальный клиент"}
                          </div>
                          {offer.requestId ? (
                            <div className="mt-0.5 text-[11px] md:hidden">
                              Заявка{" "}
                              <Link href={withCompanyNavigation(`/requests?request=${offer.requestId}`, companyId)} className="font-semibold underline">
                                {requestLabel(offer)}
                              </Link>
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-1.5">
                          <OfferStageBadge offer={offer} />
                        </td>
                        <td className="px-3 py-1.5 text-[var(--text-secondary)]">{offerNextStep(offer)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{offer.lineCount}</td>
                        <td className="px-3 py-1.5 text-right font-semibold tabular-nums">{formatMoney(offer.totalAmount)}</td>
                        <td className="px-3 py-1.5 text-[var(--text-secondary)]">{offer.createdByName || offer.createdByUsername || "-"}</td>
                        <td className="px-3 py-1.5 text-[var(--text-secondary)]">{formatMoscowDateTime(offer.createdAt, { year: true })}</td>
                        <td className="px-3 py-1.5">
                          <div className="flex justify-center gap-1">
                            <Link href={withCompanyNavigation(`/commercial-offers/${offer.id}`)} className="app-action-button app-action-button--xs app-action-button--secondary">
                              Открыть
                            </Link>
                            <button
                              type="button"
                              onClick={() => void handleDownload(offer.id, "output")}
                              className="app-action-button app-action-button--xs app-action-button--secondary"
                            >
                              Excel
                            </button>
                            {isAdmin ? (
                              <button
                                type="button"
                                onClick={() => void handleDelete(offer)}
                                disabled={deletingOfferId === offer.id}
                                className="app-action-button app-action-button--xs"
                              >
                                {deletingOfferId === offer.id ? "..." : "Удалить"}
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            )}
          </div>
        </section>
      </div>
    </AppShell>
  );
}

function MetricChip({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[9px] border border-[var(--border-color)] bg-[#FBFCFE] px-2.5 py-1.5">
      <span className="text-[9px] text-[var(--text-secondary)]">{label}</span>
      <span className="ml-1.5 text-[11px] font-semibold text-[var(--text-primary)]">{value}</span>
    </div>
  );
}

function formatShortDate(value: string) {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat("ru-RU").format(date);
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
}
