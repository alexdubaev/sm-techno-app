"use client";

import { useState, type RefObject } from "react";

import { MobileSheet } from "@/components/crm/mobile/mobile-sheets";
import { ApiRequestError, importCrmQueueFile, previewCrmImport, requestJsonWithInit } from "@/lib/api";
import type { CrmImportPreview } from "@/lib/types";

type Manager = { id: number; name: string };
type Client = { id: number; name: string; city: string | null; region: string | null; managerId: number | null; released: number };
export type CrmAllocationQueue = { items: Client[]; managers: Manager[]; locations: string[] };
export type CrmAllocationAction = "import" | "distribution";

type AllocationPreview = {
  available: number;
  requested: number;
  counts: { managerId: number; count: number }[];
};
type AllocationResult = AllocationPreview & { allocations: { managerId: number; clientIds: number[] }[] };
type History = { managerId: number | null; actorId: number; assignedAt: string; endedAt: string | null };

const field = "min-h-11 min-w-0 rounded-xl border border-[var(--border-color)] bg-white px-3 text-base md:text-sm";
const button = "app-action-button min-h-11 rounded-xl px-4 text-sm disabled:opacity-50";
const secondary = "min-h-11 rounded-xl border border-[var(--border-color)] bg-white px-3 text-sm font-semibold disabled:opacity-50";

function message(error: unknown) {
  return error instanceof Error ? error.message : "Не удалось выполнить действие.";
}

function allocationRequest<T>(path: string, method: "POST" | "PUT", payload: object) {
  return requestJsonWithInit<T>(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    "Не удалось распределить клиентов.");
}

export function fetchCrmAllocationQueue() {
  return requestJsonWithInit<CrmAllocationQueue>("/api/crm/queue", {}, "Не удалось загрузить общую базу.");
}

export function CrmAllocationDialogs({ action, queue, onClose, onChanged, finalFocus }: {
  action: CrmAllocationAction | null;
  queue?: CrmAllocationQueue;
  onClose: () => void;
  onChanged: () => Promise<void>;
  finalFocus: RefObject<HTMLElement | null>;
}) {
  return (
    <>
      <MobileSheet title="Загрузить клиентов" className="sm:mx-auto sm:max-w-2xl"
        open={action === "import"} onClose={onClose} finalFocus={finalFocus} keepMounted>
        <QueueImport onImported={onChanged} />
      </MobileSheet>
      {queue ? (
        <MobileSheet title="Распределить клиентов" className="sm:mx-auto sm:max-w-2xl"
          open={action === "distribution"} onClose={onClose} finalFocus={finalFocus} keepMounted>
          <DistributionForm managers={queue.managers} locations={queue.locations} onDistributed={onChanged} />
        </MobileSheet>
      ) : null}
    </>
  );
}

function DistributionForm({ managers, locations, onDistributed }: { managers: Manager[]; locations: string[]; onDistributed: () => Promise<void> }) {
  const [managerIds, setManagerIds] = useState<number[]>([]);
  const [quantity, setQuantity] = useState("10");
  const [cityOrRegion, setCityOrRegion] = useState("");
  const [includeReleased, setIncludeReleased] = useState(false);
  const [preview, setPreview] = useState<AllocationPreview>();
  const [result, setResult] = useState<AllocationResult>();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const perManager = Number(quantity);
  const payload = { managerIds, perManager, cityOrRegion, includeReleased };
  function reset() {
    setPreview(undefined);
    setResult(undefined);
    setKey("");
    setError("");
  }
  async function submit(commit: boolean) {
    setBusy(true);
    setError("");
    try {
      if (commit) {
        const operationKey = key || globalThis.crypto.randomUUID();
        setKey(operationKey);
        const saved = await allocationRequest<AllocationResult>("/api/crm/distribution", "POST", { ...payload, idempotencyKey: operationKey });
        setResult(saved);
        setPreview(undefined);
        setKey("");
        await onDistributed();
      } else {
        setResult(undefined);
        setPreview(await allocationRequest<AllocationPreview>("/api/crm/distribution/preview", "POST", payload));
        setKey("");
      }
    } catch (cause) {
      if (cause instanceof ApiRequestError && cause.status === 409 && cause.detail && typeof cause.detail === "object" && "available" in cause.detail) {
        setPreview(cause.detail as AllocationPreview);
        await onDistributed();
      }
      setError(message(cause));
    } finally { setBusy(false); }
  }
  return (
      <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-4">
          <fieldset className="grid min-w-0 gap-1">
            <legend className="mb-1 text-sm font-semibold">Менеджеры</legend>
            {!managers.length ? <p className="text-sm text-[var(--text-secondary)]">В компании пока нет активных менеджеров.</p> : null}
            <div className="grid max-h-44 gap-1 overflow-y-auto sm:grid-cols-2">
              {managers.map((manager) => <label key={manager.id} className="flex min-h-10 items-center gap-2 break-words text-sm">
                <input type="checkbox" checked={managerIds.includes(manager.id)} onChange={(event) => {
                  reset();
                  setManagerIds(event.target.checked ? [...managerIds, manager.id] : managerIds.filter((id) => id !== manager.id));
                }} />{manager.name}
              </label>)}
            </div>
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 text-sm font-semibold">Клиентов на менеджера
              <input className={field} type="number" min={1} max={1000} required value={quantity} onChange={(event) => { reset(); setQuantity(event.target.value); }} />
            </label>
            <label className="grid min-w-0 gap-1 text-sm font-semibold">Город или регион
              <select className={field} value={cityOrRegion} onChange={(event) => { reset(); setCityOrRegion(event.target.value); }}>
                <option value="">Вся база</option>
                {locations.map((location) => <option key={location} value={location}>{location}</option>)}
              </select>
            </label>
          </div>
          <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={includeReleased} onChange={(event) => { reset(); setIncludeReleased(event.target.checked); }} />Включить ранее откреплённых</label>
        </fieldset>
        {preview ? <output className="block text-sm font-semibold">Доступно {preview.available} из {preview.requested} запрошенных</output> : null}
        {result ? <div className="text-sm">
          <output className="block font-semibold">Распределено {result.requested} клиентов</output>
          <ul className="mt-1 grid gap-1">
            {result.allocations.map((row) => <li key={row.managerId}>{managers.find((manager) => manager.id === row.managerId)?.name} · {row.clientIds.length}</li>)}
          </ul>
        </div> : null}
        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={secondary} disabled={busy || !managerIds.length || !Number.isInteger(perManager) || perManager < 1 || perManager > 1000}>Проверить очередь</button>
          {preview ? <button type="button" className={button} disabled={busy || preview.available < preview.requested} onClick={() => void submit(true)}>Распределить {preview.requested}</button> : null}
        </div>
      </form>
  );
}

function QueueImport({ onImported }: { onImported: () => Promise<void> }) {
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<CrmImportPreview>();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(commit: boolean) {
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      setPreview(await (commit ? importCrmQueueFile({ file }) : previewCrmImport({ file })));
      if (commit) {
        setSaved(true);
        await onImported();
      }
    } catch (cause) {
      setError(message(cause));
      if (cause instanceof ApiRequestError && cause.detail && typeof cause.detail === "object" && "errors" in cause.detail) {
        setPreview(cause.detail as CrmImportPreview);
      }
    } finally { setBusy(false); }
  }
  return (
      <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
        <p className="text-sm text-[var(--text-secondary)]">Выберите XLSX с листом «Клиенты». Достаточно колонки «Компания». Контакты можно добавить на отдельном листе «Контакты».</p>
        <label className="grid min-w-0 gap-1 text-sm font-semibold">
          Файл клиентов
          <input type="file" accept=".xlsx" className="w-full min-w-0 rounded-xl border border-[var(--border-color)] p-2 text-sm" disabled={busy}
            onChange={(event) => { setFile(event.target.files?.[0]); setPreview(undefined); setSaved(false); setError(""); }} />
        </label>
        {preview ? <>
          <output className="block text-sm">{saved ? "Импорт завершён. " : ""}Новых клиентов {preview.clientsToCreate}, обновлений {preview.clientsToUpdate}, новых контактов {preview.contactsToCreate}, конфликтов {preview.duplicateConflicts}.</output>
          {preview.columns?.length ? <ul aria-label="Распознанные колонки" className="flex flex-wrap gap-2 text-xs">
            {preview.columns.map((column) => <li key={`${column.sheet}:${column.source}`} className="rounded-md border border-[var(--border-color)] px-2 py-1">
              {column.sheet} · {column.source}{column.recognized ? "" : " (пропускается)"}
            </li>)}
          </ul> : null}
          {preview.errors.length ? <ul className="grid max-h-48 gap-1 overflow-y-auto text-sm text-red-700">
            {preview.errors.map((row, index) => <li key={index}>{row.sheet}, строка {row.row}. {row.message}</li>)}
          </ul> : null}
        </> : null}
        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={!file || busy || saved} className={secondary}>Проверить файл</button>
          {preview && !saved && !preview.errors.length && !preview.duplicateConflicts
            ? <button type="button" disabled={busy} className={button} onClick={() => void submit(true)}>Загрузить в общую базу</button> : null}
        </div>
      </form>
  );
}

export function QueueClient({ client, managers, names, onChanged, readOnly = false }: {
  client: Client;
  managers: Manager[];
  names?: ReadonlyMap<number, string>;
  onChanged: () => Promise<void>;
  readOnly?: boolean;
}) {
  const [selected, setSelected] = useState(String(client.managerId ?? ""));
  const [history, setHistory] = useState<History[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const managerName = (id: number) => names?.get(id) ?? managers.find((manager) => manager.id === id)?.name ?? `Сотрудник №${id}`;
  async function showHistory() {
    try {
      const result = await requestJsonWithInit<{ items: History[] }>(`/api/crm/clients/${client.id}/allocation`, {}, "Не удалось загрузить историю.");
      setHistory(result.items);
    } catch (cause) { setError(message(cause)); }
  }
  async function save() {
    if (readOnly) return;
    setBusy(true);
    setError("");
    try {
      await allocationRequest(`/api/crm/clients/${client.id}/allocation`, "PUT", {
        managerId: selected ? Number(selected) : null,
        expectedManagerId: client.managerId,
      });
      await onChanged();
    } catch (cause) {
      setError(message(cause));
      if (cause instanceof ApiRequestError && cause.status === 409) await onChanged();
    } finally { setBusy(false); }
  }
  return <details className="min-w-0 text-xs">
    <summary className="w-fit cursor-pointer break-words py-2 font-semibold">Закрепление</summary>
    <div className="grid min-w-0 gap-1">
      {client.region ? <span className="break-words text-xs text-[var(--text-secondary)]">{client.region}</span> : null}
      {!readOnly && <div className="flex flex-wrap gap-2">
        <select aria-label={`Ответственный за «${client.name}»`} className={`${field} w-full`} disabled={busy} value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="">Без ответственного</option>
          {client.managerId && !managers.some((manager) => manager.id === client.managerId) ? <option value={client.managerId}>{managerName(client.managerId)}</option> : null}
          {managers.map((manager) => <option key={manager.id} value={manager.id}>{manager.name}</option>)}
        </select>
        <button className={secondary} type="button" onClick={() => void save()} disabled={busy || selected === String(client.managerId ?? "")}>
          {selected === "" && client.managerId ? "Открепить" : client.managerId ? "Передать" : "Назначить"}
        </button>
      </div>}
      <details className="text-xs" onToggle={(event) => { if (event.currentTarget.open) void showHistory(); }}>
        <summary className="cursor-pointer py-2 text-[var(--text-secondary)]">История закреплений</summary>
        {history?.length ? <ul className="grid gap-1">{history.map((event) => <li key={event.assignedAt}>
          {new Date(event.assignedAt).toLocaleString("ru-RU")} · {event.managerId ? managerName(event.managerId) : "Откреплён"}
        </li>)}</ul> : <p>{history ? "Назначений пока не было." : "Загружаем историю…"}</p>}
      </details>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
    </div>
  </details>;
}

/** Ответственный за клиента в шапке карточки; «Передать» есть только там, где его даёт распределение. */
export type ClientResponsible = {
  name: string;
  /** Пользователь, чьи напоминания нужно показать в карточке админа или наблюдателя. */
  reminderOwnerId?: number;
  transfer?: {
    managerId: number | null;
    managers: Manager[];
    onChanged: () => Promise<void>;
  };
};

export function ClientResponsibleLine({ clientId, clientName, responsible, className = "" }: {
  clientId: number;
  clientName: string;
  responsible: ClientResponsible;
  className?: string;
}) {
  const { transfer } = responsible;
  const [choosing, setChoosing] = useState(false);
  const [target, setTarget] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const targetName = transfer?.managers.find((manager) => String(manager.id) === target)?.name ?? "";
  async function confirm() {
    if (!transfer || !target) return;
    setBusy(true);
    setError("");
    try {
      await allocationRequest(`/api/crm/clients/${clientId}/allocation`, "PUT", {
        managerId: Number(target),
        expectedManagerId: transfer.managerId,
      });
      setChoosing(false);
      setConfirming(false);
      await transfer.onChanged();
    } catch (cause) {
      setError(message(cause));
      if (cause instanceof ApiRequestError && cause.status === 409) await transfer.onChanged();
    } finally { setBusy(false); }
  }
  return <div className={`min-w-0 text-xs ${className}`}>
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">Ответственный: <strong>{responsible.name}</strong></span>
      {transfer && !choosing ? <button type="button" className="min-h-11 rounded-lg px-2 font-semibold text-[#174EA6] underline underline-offset-2" onClick={() => setChoosing(true)}>Передать</button> : null}
    </div>
    {transfer && choosing ? <div className="grid min-w-0 gap-2 pb-2">
      <select aria-label={`Новый ответственный за «${clientName}»`} className={`${field} w-full`} disabled={busy} value={target}
        onChange={(event) => { setTarget(event.target.value); setConfirming(false); }}>
        <option value="">Выберите менеджера</option>
        {transfer.managers.filter((manager) => manager.id !== transfer.managerId).map((manager) => <option key={manager.id} value={manager.id}>{manager.name}</option>)}
      </select>
      {confirming && target ? <p role="alert" className="break-words text-sm">
        Передать «{clientName}» менеджеру {targetName}? Прежний менеджер потеряет доступ к карточке.
      </p> : null}
      <div className="flex flex-wrap gap-2">
        {confirming && target
          ? <button type="button" className={button} disabled={busy} onClick={() => void confirm()}>{busy ? "Передаём…" : "Подтвердить передачу"}</button>
          : <button type="button" className={button} disabled={!target || busy} onClick={() => setConfirming(true)}>Передать клиента</button>}
        <button type="button" className={secondary} disabled={busy} onClick={() => { setChoosing(false); setConfirming(false); setTarget(""); setError(""); }}>Отмена</button>
      </div>
    </div> : null}
    {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
  </div>;
}
