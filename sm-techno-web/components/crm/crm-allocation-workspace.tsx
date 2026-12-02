"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { ApiRequestError, fetchPrimaryCrmClients, importCrmQueueFile, previewCrmImport, requestJsonWithInit } from "@/lib/api";
import type { CrmImportPreview, CrmWorkspaceClient } from "@/lib/types";

type Manager = { id: number; name: string };
type Client = { id: number; name: string; city: string | null; region: string | null; managerId: number | null; released: number };
type Queue = { items: Client[]; managers: Manager[]; locations: string[] };
type AllocationPreview = {
  available: number;
  requested: number;
  counts: { managerId: number; count: number }[];
};
type AllocationResult = AllocationPreview & { allocations: { managerId: number; clientIds: number[] }[] };
type History = { managerId: number | null; actorId: number; assignedAt: string; endedAt: string | null };

const field = "min-h-11 min-w-0 rounded-xl border border-[var(--border-color)] bg-white px-3 text-sm";
const button = "app-action-button min-h-11 rounded-xl px-4 text-sm disabled:opacity-50";
const secondary = "min-h-11 rounded-xl border border-[var(--border-color)] bg-white px-3 text-sm font-semibold disabled:opacity-50";
const filterField = `${field} w-full text-ellipsis font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-dark)] disabled:opacity-50`;
const filterLabel = "grid min-w-0 gap-1 text-sm font-semibold";
const pageSize = 50;

type ClientFilters = {
  search: string;
  assignment: "free" | "assigned" | "all";
  managerId: string;
  location: string;
};

const defaultFilters: ClientFilters = { search: "", assignment: "free", managerId: "", location: "" };

function normalizeFilterText(value: string | null | undefined) {
  return value?.trim().toLocaleLowerCase("ru") ?? "";
}

function message(error: unknown) {
  return error instanceof Error ? error.message : "Не удалось выполнить действие.";
}

function allocationRequest<T>(path: string, method: "POST" | "PUT", payload: object) {
  return requestJsonWithInit<T>(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    "Не удалось распределить клиентов.");
}

type AllocationListProps = {
  clients: CrmWorkspaceClient[];
  renderAllocation: (client: CrmWorkspaceClient) => ReactNode;
  ownership: (client: CrmWorkspaceClient) => string | undefined;
};

export function CrmAllocationWorkspace({ ownerId, renderClients }: {
  ownerId: number;
  renderClients: (props: AllocationListProps) => ReactNode;
}) {
  const [workspace, setWorkspace] = useState<{ queue: Queue; clients: CrmWorkspaceClient[] }>();
  const queue = workspace?.queue;
  const clientsById = useMemo(() => new Map(workspace?.clients.map((client) => [client.id, client])), [workspace]);
  const [filters, setFilters] = useState(defaultFilters);
  const [limit, setLimit] = useState(pageSize);
  const [error, setError] = useState("");
  const loadQueue = useCallback(async () => {
    try {
      const [queue, clients] = await Promise.all([
        requestJsonWithInit<Queue>("/api/crm/queue", {}, "Не удалось загрузить общую базу."),
        fetchPrimaryCrmClients(ownerId, { bypassCache: true }),
      ]);
      setWorkspace({ queue, clients: clients.items });
      setError("");
    } catch (cause) {
      setError(message(cause));
    }
  }, [ownerId]);
  useEffect(() => { void Promise.resolve().then(loadQueue); }, [loadQueue]);

  const managersById = useMemo(() => {
    const managers = new Map(queue?.managers.map(({ id, name }) => [id, name]));
    for (const { managerId } of queue?.items ?? []) {
      if (managerId !== null && !managers.has(managerId)) {
        managers.set(managerId, `Сотрудник №${managerId}`);
      }
    }
    return managers;
  }, [queue]);
  const locationsByKey = useMemo(() => {
    const locations = new Map<string, string>();
    for (const name of queue?.locations ?? []) {
      const key = normalizeFilterText(name);
      if (key && !locations.has(key)) locations.set(key, name.trim());
    }
    return locations;
  }, [queue]);

  function updateFilters(next: Partial<ClientFilters>) {
    setFilters((current) => ({ ...current, ...next }));
    setLimit(pageSize);
  }

  const query = normalizeFilterText(filters.search);
  const selectedManagerId = filters.managerId ? Number(filters.managerId) : null;
  const hasFilters = Boolean(filters.search || filters.managerId || filters.location || filters.assignment !== defaultFilters.assignment);
  const items = queue?.items.filter((client) => {
    const card = clientsById.get(client.id);
    if (!card) return false;
    const assigned = client.managerId !== null;
    if (filters.assignment === "free" && assigned) return false;
    if (filters.assignment === "assigned" && !assigned) return false;
    if (selectedManagerId !== null && selectedManagerId !== client.managerId) return false;
    if (filters.location && ![client.city, client.region].some((value) => normalizeFilterText(value) === filters.location)) return false;
    return !query || [
      client.name, client.city, client.region, card.documentName, card.phone, card.email,
      ...(card.contacts ?? []).flatMap((contact) => [contact.name, contact.phone, contact.email]),
    ].some((value) => normalizeFilterText(value).includes(query));
  }) ?? [];
  const page = items.slice(0, limit);
  const queueById = new Map(page.map((client) => [client.id, client]));
  const free = queue?.items.filter((client) => client.managerId === null && !client.released).length ?? 0;
  return (
    <section className="mx-auto grid max-w-[1300px] gap-4">
      <header className="app-surface rounded-[22px] border border-[var(--border-color)] bg-white p-4 sm:p-5">
        <h1 className="text-2xl font-bold tracking-tight">Общая база</h1>
        {queue ? <p className="mt-1 text-sm text-[var(--text-secondary)]">Всего клиентов {queue.items.length} · Готовы к распределению {free}</p> : null}
      </header>
      {error ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-700">{error}
        <button type="button" className={secondary} onClick={() => void loadQueue()}>Повторить</button>
      </div> : null}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <QueueImport onImported={loadQueue} />
        {queue ? <DistributionForm managers={queue.managers} locations={queue.locations} onDistributed={loadQueue} /> : null}
      </div>
      <section className="app-surface grid gap-3 rounded-[22px] border border-[var(--border-color)] bg-white p-4 sm:p-5">
        <div className="grid grid-cols-1 items-end gap-3 min-[375px]:grid-cols-2 xl:grid-cols-4">
          <div className={`${filterLabel} min-[375px]:col-span-2 xl:col-span-1`}>
            <label htmlFor="crm-queue-search">Поиск по базе</label>
            <input id="crm-queue-search" className={filterField} type="search" value={filters.search} onChange={(event) => updateFilters({ search: event.target.value })} placeholder="Компания, телефон или почта" />
          </div>
          <div className={filterLabel}>
            <label htmlFor="crm-queue-assignment">Закрепление</label>
            <select id="crm-queue-assignment" className={filterField} value={filters.assignment} onChange={(event) => {
              const assignment = event.target.value as ClientFilters["assignment"];
              updateFilters(assignment === "free" ? { assignment, managerId: "" } : { assignment });
            }}>
              <option value="free">Свободные</option>
              <option value="assigned">Закреплённые</option>
              <option value="all">Все клиенты</option>
            </select>
          </div>
          <div className={filterLabel}>
            <label htmlFor="crm-queue-manager">Менеджер</label>
            <select id="crm-queue-manager" className={filterField} value={filters.managerId} disabled={!queue} onChange={(event) => {
              const managerId = event.target.value;
              updateFilters(managerId ? { managerId, assignment: "assigned" } : { managerId });
            }}>
              <option value="">Все менеджеры</option>
              {[...managersById].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </div>
          <div className={`${filterLabel} min-[375px]:col-span-2 xl:col-span-1`}>
            <label htmlFor="crm-queue-location">Город или регион</label>
            <select id="crm-queue-location" className={filterField} value={filters.location} disabled={!queue} onChange={(event) => updateFilters({ location: event.target.value })}>
              <option value="">Все города и регионы</option>
              {[...locationsByKey].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {queue || !error ? <output className="text-sm text-[var(--text-secondary)]">{queue ? `Найдено клиентов ${items.length}` : "Загружаем общую базу…"}</output> : null}
          {hasFilters ? <button className={secondary} type="button" onClick={() => updateFilters(defaultFilters)}>Сбросить фильтры</button> : null}
        </div>
        {page.length > 0 ? renderClients({
          clients: page.flatMap(({ id }) => {
            const client = clientsById.get(id);
            return client ? [client] : [];
          }),
          ownership: ({ id }) => {
            const client = queueById.get(id);
            if (!client) return undefined;
            if (client.managerId === null) return client.released ? "Откреплён" : "Свободен";
            return managersById.get(client.managerId);
          },
          renderAllocation: ({ id }) => {
            const client = queueById.get(id);
            return client ? <QueueClient key={`${client.id}:${client.managerId}`} client={client} managers={queue?.managers ?? []} onChanged={loadQueue} /> : null;
          },
        }) : null}
        {queue && !items.length ? <p className="py-3 text-sm text-[var(--text-secondary)]">{hasFilters ? "По выбранным фильтрам клиентов нет." : "Свободных клиентов нет."}</p> : null}
        {items.length > limit ? <button className={secondary} type="button" onClick={() => setLimit((current) => current + pageSize)}>Показать ещё</button> : null}
      </section>
    </section>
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
    <details className="app-surface rounded-[20px] border border-[var(--border-color)] bg-white p-4 sm:p-5">
      <summary className="cursor-pointer text-base font-bold">Распределить клиентов</summary>
      <form className="mt-4 grid gap-3" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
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
    </details>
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
    <details className="app-surface rounded-[20px] border border-[var(--border-color)] bg-white p-4 sm:p-5">
      <summary className="cursor-pointer text-base font-bold">Загрузить клиентов</summary>
      <form className="mt-4 grid gap-3" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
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
    </details>
  );
}

function QueueClient({ client, managers, onChanged }: { client: Client; managers: Manager[]; onChanged: () => Promise<void> }) {
  const [selected, setSelected] = useState(String(client.managerId ?? ""));
  const [history, setHistory] = useState<History[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const managerName = (id: number) => managers.find((manager) => manager.id === id)?.name ?? `Сотрудник №${id}`;
  async function showHistory() {
    try {
      const result = await requestJsonWithInit<{ items: History[] }>(`/api/crm/clients/${client.id}/allocation`, {}, "Не удалось загрузить историю.");
      setHistory(result.items);
    } catch (cause) { setError(message(cause)); }
  }
  async function save() {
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
      <div className="flex flex-wrap gap-2">
        <select aria-label={`Ответственный за «${client.name}»`} className={`${field} w-full`} disabled={busy} value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="">Без ответственного</option>
          {client.managerId && !managers.some((manager) => manager.id === client.managerId) ? <option value={client.managerId}>{managerName(client.managerId)}</option> : null}
          {managers.map((manager) => <option key={manager.id} value={manager.id}>{manager.name}</option>)}
        </select>
        <button className={secondary} type="button" onClick={() => void save()} disabled={busy || selected === String(client.managerId ?? "")}>
          {selected === "" && client.managerId ? "Открепить" : client.managerId ? "Передать" : "Назначить"}
        </button>
      </div>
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
