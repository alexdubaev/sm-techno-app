"use client";

/* eslint-disable react-hooks/set-state-in-effect */

import { Table } from "@/components/ui/table";
import { CircleX } from "lucide-react";
import Link from "next/link";
import { withCompanyNavigation } from '@/lib/company-context';
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth-provider";
import { AppShell } from "@/components/app-shell";
import {
  CallbackSheet,
  CloseOfferSheet,
  CompleteCallbackSheet,
  MarkSentSheet,
} from "@/components/crm/action-queue/offer-action-sheets";
import { AcceptanceSheet } from "@/components/offers/acceptance-sheet";
import { OfferAcceptancePanel } from "@/components/offers/offer-acceptance-panel";
import { OfferStageBadge, formatOfferMoney as formatMoney } from "@/components/offers/offer-journal-cards";
import {
  CALLBACK_MOVES_TITLE,
  CLOSE_REASON_LABELS,
  LAST_CALLBACK_TITLE,
  callbackIsDue,
  callbackMoveLabel,
  callbackResultLabel,
  completedCallbackLabel,
  formatMoscowDateTime,
  offerNextStep,
  offerStageView,
} from "@/components/offers/offer-status";
import { requestUi } from "@/components/requests/request-api";
import {
  ResizableTableHeader,
  useResizableColumns,
  type ResizableColumnConfig,
} from "@/components/resizable-table";
import {
  downloadCommercialOfferFile,
  fetchCommercialOfferDetails,
  reopenCommercialOffer,
} from "@/lib/api";
import { LEGACY_COMPANY_ID } from "@/lib/company-context";
import type { CommercialOffer, CommercialOfferDetails, OfferCallback } from "@/lib/types";

const OFFER_LINES_TABLE_COLUMNS: ResizableColumnConfig[] = [
  { key: "index", width: 42, minWidth: 34, maxWidth: 64 },
  { key: "article", width: 122, minWidth: 96, maxWidth: 180 },
  { key: "name", width: 340, minWidth: 220, maxWidth: 560 },
  { key: "brand", width: 124, minWidth: 96, maxWidth: 190 },
  { key: "qty", width: 86, minWidth: 72, maxWidth: 120 },
  { key: "price", width: 112, minWidth: 94, maxWidth: 170 },
  { key: "amount", width: 122, minWidth: 104, maxWidth: 180 },
  { key: "delivery", width: 134, minWidth: 110, maxWidth: 210 },
  { key: "note", width: 190, minWidth: 140, maxWidth: 320 },
];

export default function CommercialOfferDetailsPage() {
  return <Suspense fallback={null}><CommercialOfferDetailsContent /></Suspense>;
}

function CommercialOfferDetailsContent() {
  const { isObserver, companyId: authCompanyId, company, user } = useAuth();
  const companyId = authCompanyId ?? undefined;
  const searchParams = useSearchParams();
  const justSaved = searchParams.get("saved") === "1";
  const checkRequested = searchParams.get("check") === "1";
  // Открыто из очереди «Требует действия»: показываем «К очереди» и сохраняем метку в ссылках на заявку.
  const fromCrm = searchParams.get("from") === "crm";
  // «Работа со счётом» есть только у СМ ТЕХНО (1С); у SIRNICE маршрута счёта нет.
  const hasInvoiceRoute = company?.capabilities?.onec ?? (!authCompanyId || authCompanyId === LEGACY_COMPANY_ID);
  const params = useParams<{ id: string }>();
  const offerId = Number(params?.id);
  const invalidOfferId = !Number.isFinite(offerId) || offerId <= 0;

  const [details, setDetails] = useState<CommercialOfferDetails | null>(null);
  const [sheet, setSheet] = useState<"mark" | "callback" | "nextCallback" | "complete" | "accept" | "close" | null>(null);
  // Завершаемый перезвон: после «Выполнено» карточка перечитывается, а шторка со следующими шагами остаётся.
  const [completing, setCompleting] = useState<OfferCallback | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isReopening, setIsReopening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { containerRef, getWidth, onResizeStart, tableWidth } = useResizableColumns(
    "sm-techno-commercial-offer-details-table-widths-v1",
    OFFER_LINES_TABLE_COLUMNS,
  );

  const loadDetails = useCallback(async (targetOfferId: number) => {
    setIsLoading(true);
    setError(null);

    try {
      const data = await fetchCommercialOfferDetails(targetOfferId);
      setDetails(data);
    } catch (requestError: unknown) {
      setError(getErrorMessage(requestError, "Не удалось загрузить КП."));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!invalidOfferId) {
      void loadDetails(offerId);
    }
  }, [invalidOfferId, loadDetails, offerId]);

  const totals = useMemo(() => {
    const lines = details?.lines ?? [];
    return {
      lines: lines.length,
      qty: lines.reduce((sum, line) => sum + line.qty, 0),
      amount: lines.reduce((sum, line) => sum + line.amountVat, 0),
    };
  }, [details]);

  async function handleDownload(kind: "source" | "output") {
    setError(null);
    setNotice(null);

    try {
      await downloadCommercialOfferFile(offerId, kind);
    } catch (requestError: unknown) {
      setError(getErrorMessage(requestError, "Не удалось скачать файл КП."));
    }
  }

  async function handleReopen() {
    setIsReopening(true);
    setError(null);
    setNotice(null);
    try {
      applyOffer((await reopenCommercialOffer(offerId, companyId)).offer, "КП возвращено в работу.");
    } catch (requestError: unknown) {
      setError(getErrorMessage(requestError, "Не удалось вернуть КП в работу."));
    } finally {
      setIsReopening(false);
    }
  }

  /** close/reopen отдают только {offer}: строки КП не меняются, карточку перечитывать не нужно. */
  function applyOffer(next: CommercialOffer, message: string) {
    setDetails((current) => (current ? { ...current, offer: next } : current));
    setNotice(message);
    setError(null);
  }

  function afterAction(message: string) {
    setNotice(message);
    setError(null);
    void loadDetails(offerId);
  }

  if (invalidOfferId) {
    return (
      <AppShell>
        <div className="rounded-[14px] bg-white p-3 text-[11px] text-[var(--stock-empty)] shadow-[0_10px_24px_rgba(7,22,46,0.06)]">
          Некорректный номер КП.
        </div>
      </AppShell>
    );
  }

  const offer = details?.offer;
  const requestHref = offer?.requestId
    ? withCompanyNavigation(`/requests?request=${offer.requestId}${fromCrm ? "&from=crm" : ""}`, companyId) : null;
  const requestLabel = offer?.requestId ? offer.requestNumber || `№${offer.requestId}` : "";

  const canWrite = Boolean(offer) && !isObserver && offer?.canWrite !== false;
  const stage = offer ? offerStageView(offer).stage : null;
  const callback = offer?.callback ?? null;
  const callbackDue = callback ? callbackIsDue(callback.dueAt) : false;
  // Исполнитель перезвона, назначенный администратором, переносит и завершает его, даже если КП писал не он.
  const canCallback = Boolean(offer) && !isObserver && Boolean(callback) && (canWrite || callback?.assigneeId === user?.id);
  // На телефоне широкое только основное действие; вторичные — компактные, с касанием не меньше 44 px.
  const actionButton = `${requestUi.button} shrink-0`;
  const primaryButton = `${requestUi.primary} min-w-0 flex-1 sm:flex-none`;
  const compactButton = `${requestUi.button} inline-flex min-w-11 shrink-0 items-center justify-center gap-1.5`;
  const nextStep = offer ? (
    <section aria-labelledby="offer-next-step" className="crm-panel grid min-w-0 gap-2 p-3">
      <h2 id="offer-next-step" className="text-sm font-bold">Следующий шаг</h2>
      <p className="min-w-0 break-words text-sm">
        {stage === "closed"
          ? `${offerStageView(offer).label}${offer.closure?.note ? ` · ${offer.closure.note}` : ""}`
          : offerNextStep(offer)}
        {callback && stage === "sent" ? ` · исполнитель ${callback.assigneeName || "не указан"}` : ""}
        {stage === "closed" && offer.closure?.reason ? ` (${CLOSE_REASON_LABELS[offer.closure.reason] ?? offer.closure.reason})` : ""}
      </p>
      {callback?.history?.length ? (
        <section aria-labelledby="offer-callback-moves" className="grid min-w-0 gap-1">
          <h3 id="offer-callback-moves" className="text-xs font-semibold text-[var(--text-secondary)]">{CALLBACK_MOVES_TITLE}</h3>
          <ul className="grid min-w-0 gap-0.5 text-sm">
            {callback.history.map((move) => (
              <li key={`${move.createdAt}-${move.newDueAt}`} className="min-w-0 break-words">{callbackMoveLabel(move)}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {offer.lastCallback ? (
        <section aria-labelledby="offer-last-callback" className="grid min-w-0 gap-0.5">
          <h3 id="offer-last-callback" className="text-xs font-semibold text-[var(--text-secondary)]">{LAST_CALLBACK_TITLE}</h3>
          <p className="min-w-0 break-words text-sm">{completedCallbackLabel(offer.lastCallback)}</p>
          <p className="min-w-0 whitespace-pre-line break-words text-sm">{callbackResultLabel(offer.lastCallback.result)}</p>
        </section>
      ) : null}
      {canWrite || canCallback ? (
        <div className="flex flex-wrap items-stretch gap-2">
          {canWrite && stage === "draft" ? (
            <button type="button" className={primaryButton} onClick={() => setSheet("mark")}>Отметить отправку</button>
          ) : null}
          {canWrite && stage === "sent" && !callback ? (
            <button type="button" className={primaryButton} onClick={() => setSheet("callback")}>Назначить перезвон</button>
          ) : null}
          {canCallback && stage === "sent" && callback ? (
            <>
              <button type="button" className={callbackDue ? primaryButton : actionButton}
                onClick={() => { setCompleting(callback); setSheet("complete"); }}>Перезвон</button>
              <button type="button" className={actionButton} onClick={() => setSheet("callback")}>Перенести перезвон</button>
            </>
          ) : null}
          {canWrite && (stage === "draft" || stage === "sent" || stage === "accepted") ? (
            <button type="button" className={compactButton} onClick={() => setSheet("close")}>
              <CircleX className="size-4 shrink-0" aria-hidden="true" /><span className="max-sm:sr-only">Закрыть КП</span>
            </button>
          ) : null}
          {canWrite && stage === "closed" ? (
            <button type="button" className={primaryButton} disabled={isReopening} onClick={() => void handleReopen()}>
              {isReopening ? "Возвращаем..." : "Вернуть в работу"}
            </button>
          ) : null}
        </div>
      ) : null}
      <MarkSentSheet open={sheet === "mark"} onClose={() => setSheet(null)} offerId={offerId} offerNumber={offer.number}
        companyId={companyId} onDone={() => afterAction("КП отмечено как отправленное.")} />
      <CallbackSheet open={sheet === "callback"} onClose={() => setSheet(null)} offerId={offerId} offerNumber={offer.number}
        companyId={companyId} current={callback} chooseAssignee={company?.role === "admin"}
        onDone={() => afterAction("Перезвон сохранён.")} />
      <CallbackSheet open={sheet === "nextCallback"} onClose={() => setSheet(null)} offerId={offerId} offerNumber={offer.number}
        companyId={companyId} current={null} chooseAssignee={company?.role === "admin"}
        onDone={() => afterAction("Перезвон сохранён.")} />
      {completing ? (
        <CompleteCallbackSheet open={sheet === "complete"} onClose={() => setSheet(null)} offerId={offerId} offerNumber={offer.number}
          companyId={companyId} callback={completing} onReschedule={() => setSheet("callback")}
          onDone={() => afterAction("Перезвон выполнен.")}
          onNext={(step) => setSheet(step === "callback" ? "nextCallback" : step === "accept" ? "accept" : "close")} />
      ) : null}
      <AcceptanceSheet open={sheet === "accept"} onClose={() => setSheet(null)} offerId={offerId} offerNumber={offer.number}
        lines={details?.lines ?? []} companyId={companyId} onDone={() => afterAction("Согласие клиента записано.")} />
      <CloseOfferSheet open={sheet === "close"} onClose={() => setSheet(null)} offerId={offerId} offerNumber={offer.number}
        companyId={companyId} stage={stage ?? undefined} onDone={(result) => applyOffer(result.offer, "КП закрыто.")} />
    </section>
  ) : null;

  return (
    <AppShell>
      <div className="crm-request-ui app-surface app-work-table-page flex flex-col gap-2 rounded-[14px] bg-white p-2 shadow-[0_10px_24px_rgba(7,22,46,0.06)]">
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="mb-1 flex flex-wrap items-center gap-1.5">
              {fromCrm ? (
                <Link href={withCompanyNavigation("/crm?queue=all", companyId)}
                  className="app-action-button app-action-button--xs inline-flex items-center max-sm:min-h-11">
                  К очереди
                </Link>
              ) : null}
              <Link href="/commercial-offers" className="text-[10px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--brand-dark)]">
                Журнал КП
              </Link>
              <span className="text-[10px] text-[var(--text-secondary)]">/</span>
              {offer ? <OfferStageBadge offer={offer} /> : null}
            </div>
            <h1 className="text-[17px] font-[650] leading-none tracking-[-0.04em] text-[var(--text-primary)]">
              {offer ? `КП ${offer.number}` : "Коммерческое предложение"}
            </h1>
            <p className="mt-0.5 max-w-[72ch] text-[10px] leading-[14px] text-[var(--text-secondary)]">
              {offer ? `${offer.clientName || "Клиент не указан"} · ${formatShortDate(offer.offerDate)}` : "Загрузка..."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {requestHref ? (
              <Link href={requestHref} className="app-action-button app-action-button--xs">
                {`Заявка ${requestLabel}`}
              </Link>
            ) : null}
            {offer?.crmClientId ? (
              <Link href={withCompanyNavigation(`/crm?documents=${offer.crmClientId}`)} className="app-action-button app-action-button--xs">
                Документы клиента
              </Link>
            ) : null}
            <MetricChip label="Строк" value={String(totals.lines)} />
            <MetricChip label="Кол-во" value={formatNumber(totals.qty)} />
            <MetricChip label="Сумма" value={formatMoney(totals.amount)} />
            <button
              type="button"
              onClick={() => void handleDownload("output")}
              disabled={!details}
              className="app-action-button app-action-button--xs max-sm:min-h-11"
            >
              Скачать Excel
            </button>
            <button
              type="button"
              onClick={() => void handleDownload("source")}
              disabled={!offer?.hasSourceFile}
              className="app-action-button app-action-button--xs max-sm:min-h-11"
            >
              Исходник
            </button>
          </div>
        </header>

        {error ? (
          <div className="rounded-[10px] border border-[#F9D4D4] bg-[#FEF2F2] px-3 py-1.5 text-[10px] text-[var(--stock-empty)]">
            {error}
          </div>
        ) : null}
        {/* «Клиенту не отправлено» верно только для черновика: после отметки отправки баннер не показываем. */}
        {justSaved && offer && stage === "draft" ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] border border-[#BFE8D2] bg-[#F0FDF4] px-3 py-1.5 text-[10px] text-[#166534]">
            <span>КП сохранено в журнале. Клиенту не отправлено.</span>
            {requestHref ? <Link href={requestHref} className="font-semibold underline">Вернуться к заявке</Link> : null}
          </div>
        ) : null}
        {notice ? (
          <div className="rounded-[10px] border border-[#BFE8D2] bg-[#F0FDF4] px-3 py-1.5 text-[10px] text-[#166534]">
            {notice}
          </div>
        ) : null}

        {nextStep}

        {offer && details ? (
          <OfferAcceptancePanel offer={offer} lines={details.lines} canWrite={canWrite} companyId={companyId}
            checkRequested={checkRequested} hasInvoiceRoute={hasInvoiceRoute} requestHref={requestHref}
            requestLabel={requestLabel} onChanged={afterAction} />
        ) : null}

        {offer ? (
          <section className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="app-work-table rounded-[14px] border border-[var(--border-color)] bg-[var(--page-bg)] p-1.5">
              <div className="app-work-table-viewport overflow-hidden rounded-[12px] border border-[var(--border-color)] bg-white">
                <div ref={containerRef} className="max-h-[calc(100dvh-12rem)] overflow-auto">
                  <Table unstyled className="min-w-full table-fixed border-collapse" style={{ width: tableWidth }}>
                    <colgroup>
                      {OFFER_LINES_TABLE_COLUMNS.map((column) => (
                        <col key={column.key} style={{ width: getWidth(column.key) }} />
                      ))}
                    </colgroup>
                    <thead className="sticky top-0 z-10 bg-[#FAFBFD] text-left text-[10px] text-[var(--text-secondary)]">
                      <tr>
                        <ResizableTableHeader columnKey="index" label="#" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                        <ResizableTableHeader columnKey="article" label="Артикул" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                        <ResizableTableHeader columnKey="name" label="Наименование" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                        <ResizableTableHeader columnKey="brand" label="Бренд" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                        <ResizableTableHeader columnKey="qty" label="Кол-во" onResizeStart={onResizeStart} className="px-3 py-2 text-right font-semibold" />
                        <ResizableTableHeader columnKey="price" label="Цена" onResizeStart={onResizeStart} className="px-3 py-2 text-right font-semibold" />
                        <ResizableTableHeader columnKey="amount" label="Сумма" onResizeStart={onResizeStart} className="px-3 py-2 text-right font-semibold" />
                        <ResizableTableHeader columnKey="delivery" label="Срок" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                        <ResizableTableHeader columnKey="note" label="Примечание" onResizeStart={onResizeStart} className="px-3 py-2 text-left font-semibold" />
                      </tr>
                    </thead>
                    <tbody>
                      {details.lines.map((line) => (
                        <tr key={line.id} className="border-t border-[var(--border-color)] text-[10px] text-[var(--text-primary)]">
                          <td className="px-3 py-1.5 tabular-nums text-[var(--text-secondary)]">{line.rowNo}</td>
                          <td className="px-3 py-1.5 tabular-nums text-[var(--text-secondary)]">{line.article || "-"}</td>
                          <td className="px-3 py-1.5">
                            <div className="line-clamp-2 text-[11px] font-medium leading-[15px]">{line.name}</div>
                            {line.warehouseName ? (
                              <div className="mt-0.5 text-[9px] text-[var(--text-secondary)]">{line.warehouseName}</div>
                            ) : null}
                          </td>
                          <td className="px-3 py-1.5 text-[var(--text-secondary)]">{line.brand || "-"}</td>
                          <td className="px-3 py-1.5 text-right tabular-nums">{formatNumber(line.qty)}</td>
                          <td className="px-3 py-1.5 text-right tabular-nums">{formatMoney(line.priceVat)}</td>
                          <td className="px-3 py-1.5 text-right font-semibold tabular-nums">{formatMoney(line.amountVat)}</td>
                          <td className="px-3 py-1.5 text-[var(--text-secondary)]">{line.deliveryTime || "-"}</td>
                          <td className="px-3 py-1.5 text-[var(--text-secondary)]">
                            <div className="line-clamp-2">{line.note || "-"}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              </div>
            </div>

            <aside className="rounded-[14px] border border-[var(--border-color)] bg-[var(--page-bg)] p-2">
              <div className="grid gap-1.5 text-[10px] text-[var(--text-secondary)]">
                <MetaRow label="Клиент" value={offer.clientName || "-"} />
                {requestHref ? (
                  <div className="rounded-[10px] bg-white px-2.5 py-1.5">
                    <div className="text-[9px] font-semibold uppercase tracking-[0.05em]">Заявка</div>
                    <Link href={requestHref} className="mt-0.5 block break-words text-[11px] font-medium text-[var(--text-primary)] underline">{requestLabel}</Link>
                  </div>
                ) : null}
                <MetaRow label="Источник" value={offer.clientSource === "onec" ? "1С" : "Локальный"} />
                <MetaRow label="Создал" value={offer.createdByName || offer.createdByUsername || "-"} />
                <MetaRow label="Создано" value={formatMoscowDateTime(offer.createdAt, { year: true })} />
                <MetaRow label="Отправлено" value={offer.sentAt ? formatMoscowDateTime(offer.sentAt, { year: true }) : "-"} />
                <MetaRow label="Получатель" value={offer.sentTo || "-"} />
                <MetaRow label="Заметка" value={offer.notes || "-"} />
              </div>
              {!!details.emailDeliveries?.length && <section aria-labelledby="offer-email-deliveries" className="px-1.5 pt-4">
                <h2 id="offer-email-deliveries" className="text-sm font-semibold">Отправки по почте</h2>
                <ol className="mt-2 text-sm">
                  {details.emailDeliveries.map((delivery) => <li key={delivery.id} className="border-t border-[var(--border-color)] py-2">
                    <p className="font-medium [overflow-wrap:anywhere]">{delivery.recipient}</p>
                    <p className="text-xs text-[var(--text-secondary)]">
                      <time dateTime={delivery.sentAt}>{formatMoscowDateTime(delivery.sentAt, { year: true })}</time>
                      {' · '}{delivery.actorName}
                    </p>
                  </li>)}
                </ol>
              </section>}
            </aside>
          </section>
        ) : (
          <div className="rounded-[12px] border border-[var(--border-color)] bg-[var(--page-bg)] px-3 py-6 text-[11px] text-[var(--text-secondary)]">
            {isLoading ? "Загружаем КП..." : "КП не найдено."}
          </div>
        )}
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

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[10px] bg-white px-2.5 py-1.5">
      <div className="text-[9px] font-semibold uppercase tracking-[0.05em]">{label}</div>
      <div className="mt-0.5 break-words text-[11px] font-medium text-[var(--text-primary)]">{value}</div>
    </div>
  );
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 }).format(
    Number.isFinite(value) ? value : 0,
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
