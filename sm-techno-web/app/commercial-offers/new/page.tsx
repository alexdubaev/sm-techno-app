"use client";

import Link from "next/link";
import { LEGACY_COMPANY_ID, withCompanyNavigation } from '@/lib/company-context';
import { useRouter, useSearchParams } from "next/navigation";
import {
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type SyntheticEvent,
} from "react";

import { AppShell } from "@/components/app-shell";
import { useAuth } from "@/components/auth-provider";
import { DocumentExtractionPanel } from "@/components/crm/document-extraction-panel";
import { CatalogOfferLines, type EditableOfferLine } from "./catalog-offer-lines";
import { linesFromRequest, useOfferRequest, type ExcelOffer, type OfferRequestSource } from "./offer-request";
import {
  ApiRequestError,
  createCommercialOfferFromDraft,
  createCommercialOfferFromExcel,
  generateClientArticleOffer,
  fetchClients,
} from "@/lib/api";
import { parseServerDate } from "@/components/requests/request-status";
import { requestErrorMessage, requestsApi } from "@/components/requests/request-api";
import type { ArticleOfferResolution, CrmClient, DocumentAssistantJob } from "@/lib/types";

const resolutionLabel: Record<ArticleOfferResolution["status"], string> = {
  matched: "Найден в каталоге",
  not_found: "Артикул не найден",
  ambiguous: "Неоднозначное совпадение",
  duplicate: "Дубликат строки",
  zero_stock: "Нет остатка",
  not_evaluated: "Не проверен",
};

const MANUAL_CLIENT_VALUE = "manual";
const MANUAL_CLIENT_LABEL = "Новый локальный клиент";

export default function NewCommercialOfferPage() {
  const {isObserver, companyId} = useAuth();
  if (isObserver) return (
    <AppShell>
      <section className="app-surface rounded-xl p-4">
        <h1>Коммерческие предложения</h1>
        <p>Создание предложения доступно сотрудникам с правом редактирования.</p>
        <Link className="underline" href={withCompanyNavigation("/commercial-offers", companyId)}>Журнал КП</Link>
      </section>
    </AppShell>
  );
  return <Suspense fallback={null}><OfferEditorEntry /></Suspense>;
}

function OfferEditorEntry() {
  const { companyId } = useAuth();
  const search = useSearchParams();
  const raw = search.get("request") ?? "";
  const fromExcel = search.get("source") === "supply-excel";
  // Открыто из очереди: метка from=crm сохраняется в ссылках на заявку (подпись «К ближайшим событиям»).
  const fromCrm = search.get("from") === "crm";
  const requestId = /^[1-9]\d*$/.test(raw) ? Number(raw) : null;
  const state = useOfferRequest(requestId, companyId, fromExcel);
  if (requestId === null) return <CommercialOfferEditor source={null} />;
  const back = <Link className="underline" href={withCompanyNavigation(`/requests?request=${requestId}${fromCrm ? "&from=crm" : ""}`, companyId)}>Вернуться к заявке</Link>;
  if (state.status !== "ready") {
    return (
      <AppShell>
        <section className="app-surface grid gap-2 rounded-xl p-4">
          <h1>Создать КП</h1>
          {state.status === "error" ? <p role="alert">{state.message}</p> : <output>Загружаем заявку…</output>}
          {back}
        </section>
      </AppShell>
    );
  }
  const { request } = state.source;
  const blocker = request.archived_at ? "Заявка в архиве."
    : !request.can_write ? "Нет права создавать КП по этой заявке."
      : !request.client_id ? "Привяжите клиента к заявке, чтобы создать КП." : "";
  if (blocker) {
    return (
      <AppShell>
        <section className="app-surface grid gap-2 rounded-xl p-4">
          <h1>Создать КП</h1>
          <p role="alert">{blocker}</p>
          {back}
        </section>
      </AppShell>
    );
  }
  const { excel } = state.source;
  if (excel && excel.status !== "ready") {
    return <ExcelNeedsReview excel={excel} requestId={requestId} companyId={companyId} />;
  }
  return <CommercialOfferEditor key={`${companyId}:${request.id}:${excel?.answerId ?? ''}`} source={state.source} />;
}

function ExcelNeedsReview({ excel, requestId, companyId }: {
  excel: Exclude<ExcelOffer, { status: "ready" }>; requestId: number; companyId: string | null;
}) {
  const fromCrm = useSearchParams().get("from") === "crm";
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef<string | null>(null);
  const issues = excel.status === "absent" ? ["В последнем ответе снабжения нет файла Excel."] : excel.issues;

  async function reopen() {
    if (excel.status !== "clarify" || busy || sent) return;
    operation.current ??= crypto.randomUUID();
    setBusy(true);
    setError("");
    try {
      const detail = issues.slice(0, 5).join("\n");
      await requestsApi(`/${requestId}/supply/reopen`, "POST", {
        body: `Уточните Excel для КП и приложите исправленный файл. Все замечания доступны по кнопке «Проверить Excel для КП».\n${detail}`,
        expected_answer_id: excel.answerId,
        operation_key: operation.current,
      }, undefined, companyId ?? undefined);
      setSent(true);
    } catch (failure) {
      setError(requestErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return <AppShell>
    <section className="app-surface grid gap-3 rounded-xl p-4">
      <h1>Черновик КП из Excel</h1>
      {sent ? <output>Уточнение отправлено в снабжение.</output> : <>
        <ul className="list-disc space-y-1 pl-5">{issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
        {error && <p role="alert">{error}</p>}
        {excel.status === "clarify" && <button type="button" disabled={busy} className="app-action-button w-fit" onClick={() => void reopen()}>
          Вернуть на уточнение в снабжение
        </button>}
      </>}
      <Link className="underline" href={withCompanyNavigation(`/requests?request=${requestId}${fromCrm ? "&from=crm" : ""}`, companyId)}>Вернуться к заявке</Link>
    </section>
  </AppShell>;
}

function CommercialOfferEditor({ source }: { source: OfferRequestSource | null }) {
  const router = useRouter();
  const fromCrm = useSearchParams().get("from") === "crm";
  const { companyId, isAdmin } = useAuth();
  const request = source?.request ?? null;
  const companyCatalog = Boolean(companyId && companyId !== LEGACY_COMPANY_ID);
  const canUseManualClient = !companyCatalog || isAdmin;
  const [mode, setMode] = useState<"catalog" | "excel">("catalog");
  const isCatalog = request !== null || mode === "catalog";
  const imported = source?.excel?.status === "ready" ? source.excel : null;
  const [offerLines, setOfferLines] = useState<EditableOfferLine[]>(() => {
    if (imported) return imported.lines.map(({ requestedQty: _requested, requestLineId: _line, ...line }) => ({ ...line, note: "" }));
    return source ? linesFromRequest(source.lines) : [];
  });
  const [pricesChecked, setPricesChecked] = useState(false);
  const submitGuard = useRef(false);
  const operationKey = useRef<string | null>(null);
  const [resolution, setResolution] = useState<ArticleOfferResolution[]>([]);
  const [isMatching, setIsMatching] = useState(false);
  const requestSelection = useRef(0);
  const requestLineIds = useRef(new Set<string>());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [clients, setClients] = useState<CrmClient[]>([]);
  const [clientValue, setClientValue] = useState(canUseManualClient ? MANUAL_CLIENT_VALUE : "");
  const [clientSearch, setClientSearch] = useState(canUseManualClient ? MANUAL_CLIENT_LABEL : "");
  const [isClientPickerOpen, setIsClientPickerOpen] = useState(false);
  const [manualClientName, setManualClientName] = useState("");
  const [notes, setNotes] = useState("");
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [isLoadingClients, setIsLoadingClients] = useState(!source);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedElsewhere, setSavedElsewhere] = useState(false);

  const localClient = clients.find((client) => client.source === "local" && buildClientValue(client) === clientValue);

  useEffect(() => {
    if (source) return;
    void fetchClients()
      .then((items) => {
        setClients(items);
        const firstLocal = items.find((client) => client.source === "local");
        const firstOneC = items.find((client) => client.source === "onec");
        const first = firstLocal ?? firstOneC;
        if (first) {
          setClientValue(buildClientValue(first));
          setClientSearch(formatClientSearchValue(first));
        }
      })
      .catch((requestError: unknown) => {
        setError(getErrorMessage(requestError, "Не удалось загрузить клиентов."));
      })
      .finally(() => setIsLoadingClients(false));
  }, [companyId, source]);

  const linesReady = offerLines.length > 0 && offerLines.every((line) => line.name.trim() &&
    line.priceVat.trim() && Number.isFinite(Number(line.priceVat)) && Number(line.priceVat) >= 0 &&
    line.qty.trim() && Number.isFinite(Number(line.qty)) && Number(line.qty) > 0);
  const canSaveFromRequest = linesReady && pricesChecked;

  const filteredClients = useMemo(() => {
    const query = normalizeClientSearch(clientSearch);
    const source =
      query && query !== normalizeClientSearch(MANUAL_CLIENT_LABEL)
        ? clients.filter((client) => clientMatchesSearch(client, query))
        : clients;
    return source.slice(0, 50);
  }, [clientSearch, clients]);

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSavedElsewhere(false);

    if (submitGuard.current) return;
    const clientPayload = request
      ? { clientSource: "local" as const, clientId: request.client_id, clientName: request.client_name ?? "" }
      : resolveClientPayload(clientValue, manualClientName, clients);
    if (!clientPayload) {
      setError(canUseManualClient ? "Выберите клиента или введите его название." : "Выберите назначенного вам клиента.");
      return;
    }

    if (!isCatalog && !excelFile) {
      setError("Выберите Excel-файл .xlsx для создания КП.");
      return;
    }

    if (isCatalog && !linesReady) {
      setError("Добавьте позиции, укажите наименование, количество больше нуля и цену для каждой строки.");
      return;
    }
    if (request && !pricesChecked) {
      setError("Подтвердите, что клиентские цены проверены.");
      return;
    }

    submitGuard.current = true;
    setIsSubmitting(true);
    try {
      const offer = { ...clientPayload, notes: notes.trim() };
      let result;
      if (isCatalog) {
        const lines = offerLines.map(({ manual: _manual, ...line }) => ({
          ...line, qty: Number(line.qty), priceVat: Number(line.priceVat),
        }));
        // Ключ один на всю форму (и у КП без заявки): повтор после сбоя сети не создаст второе КП.
        operationKey.current ??= crypto.randomUUID();
        result = await createCommercialOfferFromDraft(request
          ? { ...offer, lines, requestId: request.id, operationKey: operationKey.current,
            supplyAnswerId: imported?.answerId, supplySnapshotKey: imported?.snapshotKey }
          : { ...offer, lines, operationKey: operationKey.current });
      } else {
        result = await createCommercialOfferFromExcel({ ...offer, file: excelFile! });
      }

      router.push(withCompanyNavigation(`/commercial-offers/${result.offer.id}${request ? `?saved=1${fromCrm ? "&from=crm" : ""}` : ""}`, companyId));
    } catch (requestError: unknown) {
      if (isCatalog && requestError instanceof ApiRequestError && requestError.status === 409 && operationKey.current) {
        // Прежняя отправка уже сохранила КП (ответ сервера потерялся), а форму с тех пор изменили. Новый ключ:
        // следующее сохранение создаст отдельное КП, если менеджеру нужно именно оно.
        operationKey.current = null;
        setSavedElsewhere(true);
        setError("КП по этой форме уже сохранено до изменений. Проверьте его в журнале или сохраните ещё раз как новое КП.");
      } else {
        setError(getErrorMessage(requestError, "Не удалось создать КП."));
      }
    } finally {
      submitGuard.current = false;
      setIsSubmitting(false);
    }
  }

  async function matchRequest(job: DocumentAssistantJob) {
    if (!localClient || job.clientId !== localClient.id || isMatching) return;
    const selection = requestSelection.current;
    setIsMatching(true);
    setResolution([]);
    setError(null);
    try {
      const result = await generateClientArticleOffer(localClient.id, { articlesJobId: job.id, preview: true });
      if (selection !== requestSelection.current) return;
      setResolution(result.articleResolution);
      const draft = (result.draftLines ?? []).map((line) => ({
        ...line, lineId: crypto.randomUUID(), qty: String(line.qty), priceVat: line.priceVat ? String(line.priceVat) : "",
        deliveryTime: line.deliveryTime ?? "", note: line.note ?? "",
      }));
      for (const line of draft) requestLineIds.current.add(line.lineId);
      setOfferLines((current) => [
        ...current,
        ...draft.filter((line) => !current.some((item) => item.itemId === line.itemId)),
      ]);
    } catch (requestError: unknown) {
      if (selection === requestSelection.current)
        setError(getErrorMessage(requestError, "Не удалось подобрать позиции по заявке."));
    } finally {
      if (selection === requestSelection.current) setIsMatching(false);
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    setExcelFile(event.target.files?.[0] ?? null);
  }

  function handleExcelDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const file = event.dataTransfer.files?.[0] ?? null;
    if (file) {
      setExcelFile(file);
    }
  }

  function resetRequest(nextClientValue: string) {
    if (nextClientValue === clientValue) return;
    requestSelection.current += 1;
    setIsMatching(false);
    setResolution([]);
    const previousRequestLines = requestLineIds.current;
    requestLineIds.current = new Set();
    setOfferLines((current) => current.filter((line) => !previousRequestLines.has(line.lineId)));
  }

  function handleClientSearchChange(value: string) {
    setClientSearch(value);
    setIsClientPickerOpen(true);
    if (canUseManualClient && normalizeClientSearch(value) === normalizeClientSearch(MANUAL_CLIENT_LABEL)) {
      resetRequest(MANUAL_CLIENT_VALUE);
      setClientValue(MANUAL_CLIENT_VALUE);
      return;
    }

    const matchedClient = clients.find((client) => formatClientSearchValue(client) === value);
    const next = matchedClient ? buildClientValue(matchedClient) : "";
    resetRequest(next);
    setClientValue(next);
  }

  function handleClientSelect(client: CrmClient) {
    resetRequest(buildClientValue(client));
    setClientValue(buildClientValue(client));
    setClientSearch(formatClientSearchValue(client));
    setIsClientPickerOpen(false);
  }

  function handleManualClientSelect() {
    resetRequest(MANUAL_CLIENT_VALUE);
    setClientValue(MANUAL_CLIENT_VALUE);
    setClientSearch(MANUAL_CLIENT_LABEL);
    setIsClientPickerOpen(false);
  }

  function handleClientSearchClear() {
    resetRequest("");
    setClientValue("");
    setClientSearch("");
    setIsClientPickerOpen(true);
  }

  return (
    <AppShell>
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="flex flex-col gap-2 rounded-[14px] bg-white p-2 shadow-[0_10px_24px_rgba(7,22,46,0.06)]"
      >
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h1 className="text-[17px] font-[650] leading-none tracking-[-0.04em] text-[var(--text-primary)]">
              Создать КП
            </h1>
            <p className="mt-0.5 max-w-[64ch] text-[10px] leading-[14px] text-[var(--text-secondary)]">
              КП создается отдельно от счета: оно не резервирует и не списывает остатки.
              {request ? ` Заявка ${request.request_number ?? `№${request.id}`}: сохранение не отправляет КП клиенту.` : ""}
            </p>
          </div>
          <div className="flex gap-1">
            {request ? (
              <Link href={withCompanyNavigation(`/requests?request=${request.id}${fromCrm ? "&from=crm" : ""}`, companyId)}
                className="app-action-button app-action-button--xs max-sm:min-h-11">
                Вернуться к заявке
              </Link>
            ) : null}
            <Link
              href={withCompanyNavigation("/commercial-offers", companyId)}
              className="app-action-button app-action-button--xs max-sm:min-h-11"
            >
              Журнал КП
            </Link>
            <button
              type="submit"
              disabled={isSubmitting || isMatching || (request !== null && !canSaveFromRequest)}
              className="app-action-button app-action-button--xs max-sm:min-h-11"
            >
              {isSubmitting ? "Формируем..." : request ? "Сохранить КП" : "Сформировать"}
            </button>
          </div>
        </header>

        {error ? (
          <div role="alert" className="rounded-[10px] border border-[#F9D4D4] bg-[#FEF2F2] px-3 py-1.5 text-[10px] text-[var(--stock-empty)]">
            {error}
            {savedElsewhere ? <> <Link className="underline underline-offset-2"
              href={withCompanyNavigation(request ? `/requests?request=${request.id}` : "/commercial-offers", companyId)}>
              {request ? "Открыть КП заявки" : "Открыть журнал КП"}</Link></> : null}
          </div>
        ) : null}

        {!request ? (
          <fieldset className="flex flex-wrap gap-3 px-2 py-1 text-sm">
            <legend className="sr-only">Источник позиций</legend>
            <label className="flex items-center gap-2"><input type="radio" name="offer-source" checked={isCatalog} onChange={() => setMode("catalog")} />Каталог и ручные строки</label>
            <label className="flex items-center gap-2"><input type="radio" name="offer-source" checked={!isCatalog} onChange={() => setMode("excel")} />Из Excel</label>
          </fieldset>
        ) : null}
        <section className="grid gap-2 lg:grid-cols-[minmax(260px,0.85fr)_minmax(0,1.15fr)]">
          <div className="rounded-[14px] border border-[var(--border-color)] bg-[var(--page-bg)] p-2">
            <div className="grid gap-2">
              {request ? (
                <div>
                  <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.05em] text-[var(--text-secondary)]">
                    Клиент (из заявки)
                  </span>
                  <p className="min-h-[34px] break-words rounded-[10px] border border-[var(--border-color)] bg-[var(--page-bg)] px-2.5 py-2 text-[11px] font-semibold text-[var(--text-primary)]">
                    {request.client_name}
                  </p>
                </div>
              ) : <div
                className="relative"
                onBlur={(event) => {
                  // Keep the picker open while focus moves inside it (clear
                  // button, suggestions) so keyboard users can Tab into it.
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsClientPickerOpen(false);
                }}
              >
                <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.05em] text-[var(--text-secondary)]">
                  Клиент
                </span>
                <div className="relative">
                  <input
                    type="text"
                    value={clientSearch}
                    onChange={(event) => handleClientSearchChange(event.target.value)}
                    onFocus={() => setIsClientPickerOpen(true)}
                    disabled={isLoadingClients}
                    placeholder="Поиск по названию, ИНН или КПП"
                    className="h-[34px] w-full max-sm:h-11 max-sm:text-base rounded-[10px] border border-[var(--border-color)] bg-white px-2.5 pr-8 text-[11px] text-[var(--text-primary)] outline-none transition focus:border-[var(--brand-yellow)]"
                  />
                  {clientSearch ? (
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={handleClientSearchClear}
                      className="absolute right-1 top-1/2 flex h-5 w-5 max-sm:h-10 max-sm:w-10 -translate-y-1/2 items-center justify-center rounded-full text-[14px] leading-none text-[var(--text-secondary)] transition hover:bg-[var(--page-bg)] hover:text-[var(--text-primary)]"
                      aria-label="Очистить клиента"
                    >
                      ×
                    </button>
                  ) : null}
                </div>
                {isClientPickerOpen ? (
                  <div
                    className="absolute left-0 right-0 top-[calc(100%+4px)] z-30 max-h-[214px] overflow-x-hidden overflow-y-auto rounded-[10px] border border-[var(--border-color)] bg-white p-1 shadow-[0_14px_30px_rgba(15,23,42,0.18)]"
                  >
                    {canUseManualClient ? <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={handleManualClientSelect}
                      className={`mb-1 w-full rounded-[8px] border px-2.5 py-1.5 text-left text-[10px] transition ${
                        clientValue === MANUAL_CLIENT_VALUE
                          ? "border-[var(--brand-yellow)] bg-[var(--brand-light)] text-[var(--brand-dark)]"
                          : "border-transparent text-[var(--text-primary)] hover:border-[var(--border-color)] hover:bg-[var(--page-bg)]"
                      }`}
                    >
                      <span className="block truncate font-semibold">{MANUAL_CLIENT_LABEL}</span>
                    </button> : null}
                    {filteredClients.length > 0 ? (
                      <div className="grid min-w-0 gap-1">
                        {filteredClients.map((client) => {
                          const value = buildClientValue(client);
                          const isSelected = value === clientValue;
                          return (
                            <button
                              key={value}
                              type="button"
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => handleClientSelect(client)}
                              className={`min-w-0 w-full overflow-hidden rounded-[8px] border px-2.5 py-1.5 text-left text-[10px] transition ${
                                isSelected
                                  ? "border-[var(--brand-yellow)] bg-[var(--brand-light)] text-[var(--brand-dark)]"
                                  : "border-transparent text-[var(--text-primary)] hover:border-[var(--border-color)] hover:bg-[var(--page-bg)]"
                              }`}
                            >
                              <span className="block min-w-0 truncate font-semibold">
                                {client.source === "onec" ? "1С" : "Локальный"} · {formatClientDisplayName(client)}
                              </span>
                              <span className="mt-0.5 block min-w-0 truncate text-[9px] text-[var(--text-secondary)]">
                                ИНН {client.inn || "-"} · КПП {client.kpp || "-"}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="px-2.5 py-2 text-[10px] text-[var(--text-secondary)]">
                        Клиенты не найдены.
                      </div>
                    )}
                  </div>
                ) : null}
              </div>}

              {!request && canUseManualClient && clientValue === MANUAL_CLIENT_VALUE ? (
                <label>
                  <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.05em] text-[var(--text-secondary)]">
                    Название клиента
                  </span>
                  <input
                    type="text"
                    value={manualClientName}
                    onChange={(event) => setManualClientName(event.target.value)}
                    placeholder="Компания или контакт"
                    className="h-[34px] w-full max-sm:h-11 max-sm:text-base rounded-[10px] border border-[var(--border-color)] bg-white px-2.5 text-[11px] text-[var(--text-primary)] outline-none transition focus:border-[var(--brand-yellow)]"
                  />
                </label>
              ) : null}

              <label>
                <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.05em] text-[var(--text-secondary)]">
                  Комментарий
                </span>
                <textarea
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  rows={4}
                  placeholder="Внутренняя заметка к КП"
                  className="w-full resize-none rounded-[10px] border border-[var(--border-color)] bg-white px-2.5 py-2 text-[11px] text-[var(--text-primary)] outline-none transition focus:border-[var(--brand-yellow)]"
                />
              </label>

              {source ? <SupplyAnswer source={source} /> : null}
              {imported && <section aria-label="Позиции из Excel" className="space-y-1 text-[11px]">
                <p>Позиции загружены из ответа снабжения.</p>
                {imported.lines.filter((line) => Number(line.qty) < Number(line.requestedQty)).map((line) => (
                  <p key={line.lineId}>{line.article} · запрошено {line.requestedQty}, доступно {line.qty}</p>
                ))}
              </section>}
              {request ? (
                <label className="flex items-start gap-2 text-[11px] text-[var(--text-primary)] max-sm:min-h-11 max-sm:items-center">
                  <input type="checkbox" className="mt-0.5 h-4 w-4" checked={pricesChecked}
                    onChange={(event) => setPricesChecked(event.target.checked)} />
                  Клиентские цены проверены
                </label>
              ) : null}
            </div>
          </div>

          {isCatalog ? (
            <CatalogOfferLines companyId={companyId} lines={offerLines} onChange={(next) => {
              setOfferLines(next);
              setPricesChecked(false);
            }} />
          ) : <div className="rounded-[14px] border border-[var(--border-color)] bg-white p-2">
            <div
              onDragOver={(event) => event.preventDefault()}
              onDrop={handleExcelDrop}
              className="flex min-h-[184px] flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border-color)] bg-[var(--page-bg)] p-4 text-center transition hover:border-[var(--brand-yellow)] hover:bg-white"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={handleFileChange}
                className="sr-only"
              />
              <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                Перетащите Excel-файл .xlsx
              </span>
              <span className="mt-1 max-w-[54ch] text-[10px] leading-4 text-[var(--text-secondary)]">
                Поддерживаются колонки с артикулом, наименованием, количеством, ценой, сроком и примечанием.
              </span>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="app-action-button app-action-button--xs mt-3 max-sm:min-h-11"
              >
                Выбрать файл
              </button>
              {excelFile ? (
                <span className="mt-3 rounded-[10px] border border-[var(--border-color)] bg-white px-3 py-2 text-[10px] text-[var(--text-primary)]">
                  Выбран файл: <span className="font-semibold">{excelFile.name}</span>
                </span>
              ) : null}
            </div>
          </div>}
        </section>
      </form>
      {companyCatalog && !request && isCatalog && localClient ? (
        <div className="mt-3 grid gap-2">
          <DocumentExtractionPanel key={localClient.id} clientId={localClient.id} purpose="articles"
            onConfirmed={(job) => void matchRequest(job)} />
          {isMatching ? <output className="app-notice">Подбираем позиции…</output> : null}
          {resolution.length ? (
            <section aria-label="Результат подбора" className="app-notice grid gap-1">
              <h2 className="font-semibold">Результат подбора</h2>
              <ul>
                {resolution.map((row, index) => (
                  <li key={index} className="break-words">Строка {row.sourceRow} · {row.article} · {resolutionLabel[row.status]}</li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </AppShell>
  );
}

function SupplyAnswer({ source }: { source: OfferRequestSource }) {
  const { answer, answerFailed } = source;
  if (!answer && !answerFailed) return null;
  const at = parseServerDate(answer?.created_at);
  return (
    <section aria-label="Ответ снабжения" className="rounded-[10px] border border-[var(--border-color)] bg-white px-2.5 py-2 text-[11px]">
      <h2 className="mb-1 text-[9px] font-semibold uppercase tracking-[0.05em] text-[var(--text-secondary)]">
        Ответ снабжения{at ? ` · ${at.toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}` : ""}
      </h2>
      {answer ? <p className="whitespace-pre-wrap break-words text-[var(--text-primary)]">{answer.body}</p>
        : <p className="text-[var(--text-secondary)]">Ответ снабжения не удалось загрузить.</p>}
    </section>
  );
}

function buildClientValue(client: CrmClient) {
  return `${client.source}:${client.id}`;
}

function formatClientSearchValue(client: CrmClient) {
  const parts = [`${client.source === "onec" ? "1С" : "Локальный"} · ${formatClientDisplayName(client)}`];
  if (client.inn) {
    parts.push(`ИНН ${client.inn}`);
  }
  if (client.kpp) {
    parts.push(`КПП ${client.kpp}`);
  }
  return parts.join(" · ");
}

function normalizeClientSearch(value: string) {
  return value.toLocaleLowerCase("ru-RU").replace(/\s+/g, " ").trim();
}

function clientMatchesSearch(client: CrmClient, query: string) {
  const haystack = normalizeClientSearch(
    [
      client.documentName,
      client.fullName,
      client.name,
      client.inn,
      client.kpp,
      client.source === "onec" ? "1С" : "локальный",
    ]
      .filter(Boolean)
      .join(" "),
  );
  return haystack.includes(query);
}

function resolveClientPayload(
  clientValue: string,
  manualClientName: string,
  clients: CrmClient[],
): { clientSource: "onec" | "local" | "manual"; clientId?: number | null; clientName: string } | null {
  if (clientValue === MANUAL_CLIENT_VALUE) {
    const clientName = manualClientName.trim();
    return clientName ? { clientSource: "manual", clientId: null, clientName } : null;
  }

  const [source, rawId] = clientValue.split(":");
  const id = Number(rawId);
  const client = clients.find((item) => item.source === source && item.id === id);
  if (!client) {
    return null;
  }

  return {
    clientSource: client.source,
    clientId: client.id,
    clientName: formatClientDisplayName(client),
  };
}

function formatClientDisplayName(client: CrmClient) {
  return client.documentName || client.fullName || client.name || "-";
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
}
