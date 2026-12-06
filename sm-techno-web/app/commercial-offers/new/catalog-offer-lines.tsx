"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { control, fieldLabel, secondaryAction } from "@/components/documents/document-ui";
import { previewLinePrices } from "@/components/requests/use-line-prices";
import { fetchStockCatalog } from "@/lib/api";
import { withCompanyNavigation } from "@/lib/company-context";
import type { CommercialOfferDraftLine, StockItem } from "@/lib/types";

export type EditableOfferLine = Omit<CommercialOfferDraftLine, "qty" | "priceVat"> & {
  qty: string;
  priceVat: string;
  /** Строка без товара из каталога: название и артикул вводит менеджер. */
  manual?: boolean;
  /** Справка о закупке от снабжения. Только подпись, в цену не попадает. */
  purchaseHint?: string;
};

type Props = {
  companyId: string | null;
  lines: EditableOfferLine[];
  onChange: (lines: EditableOfferLine[] | ((current: EditableOfferLine[]) => EditableOfferLine[])) => void;
};

export function CatalogOfferLines({ companyId, lines, onChange }: Props) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<StockItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const timeout = window.setTimeout(() => {
      setLoading(true);
      setError("");
      void fetchStockCatalog({ search: query, category: "", onlyInStock: false, page: 1, pageSize: 30 })
        .then(({ items }) => {
          if (active) setItems([...new Map(items.map((item) => [item.catalogRowKey || String(item.id), item])).values()]);
        })
        .catch((failure: unknown) => {
          if (active) {
            setItems([]);
            setError(failure instanceof Error ? failure.message : "Не удалось загрузить каталог.");
          }
        })
        .finally(() => { if (active) setLoading(false); });
    }, 200);
    return () => { active = false; window.clearTimeout(timeout); };
  }, [companyId, query]);

  function add(item: StockItem) {
    const warehouseId = item.rowWarehouseId;
    const lineId = crypto.randomUUID();
    onChange([...lines, {
      lineId, itemId: item.id, article: item.sku, name: item.printName || item.name,
      brand: item.categoryName, qty: "1", priceVat: "",
      warehouseId, warehouseName: warehouseId !== null ? item.rowWarehouseName : "", deliveryTime: "", note: "",
    }]);
    // Подсказку цены даёт сервер по правилу позиций заявки: склад, исключённый из клиентского прайса, цены не даёт.
    // Менеджер цену всё равно проверяет; если он уже ввёл свою, подсказка её не трогает.
    void previewLinePrices([{ source: warehouseId !== null ? "stock" : "catalog", item_id: item.id, warehouse_id: warehouseId, qty: 1 }], companyId ?? undefined)
      .then(([price]) => {
        const value = price?.sale_price_vat;
        if (!value || value <= 0) return;
        onChange((current) => current.map((line) => line.lineId === lineId && !line.priceVat ? { ...line, priceVat: String(value) } : line));
      })
      .catch(() => undefined);
  }

  function addManual() {
    onChange([...lines, {
      lineId: crypto.randomUUID(), itemId: null, article: "", name: "", brand: "", qty: "1", priceVat: "",
      warehouseId: null, warehouseName: "", deliveryTime: "", note: "", manual: true,
    }]);
  }

  function edit(lineId: string, field: "qty" | "priceVat" | "name" | "article" | "deliveryTime" | "note", value: string) {
    onChange(lines.map((line) => line.lineId === lineId ? { ...line, [field]: value } : line));
  }

  return (
    <section className="grid min-w-0 content-start gap-3 rounded-[14px] border border-[var(--border-color)] bg-[var(--page-bg)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Позиции КП</h2>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={secondaryAction} onClick={addManual}>Добавить строку вручную</button>
          <Link href={withCompanyNavigation("/stock", companyId)} className="text-sm underline underline-offset-2">Открыть каталог</Link>
        </div>
      </div>
      <label className={fieldLabel}>Поиск позиции
        <input className={control} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Артикул или наименование" />
      </label>
      {error ? <p role="alert" className="app-notice app-notice--error">{error}</p> : null}
      {loading ? <output className="text-sm text-[var(--text-secondary)]">Загружаем каталог…</output> : null}
      {!loading && !error && !items.length ? (
        <p className="text-sm text-[var(--text-secondary)]">{query.trim() ? "Позиции не найдены." : "Каталог пока пуст."}</p>
      ) : null}
      {items.length ? <ul aria-label="Результаты поиска" className="grid max-h-56 gap-1 overflow-y-auto">
        {items.map((item) => {
          const warehouse = item.rowWarehouseId !== null ? ` (${item.rowWarehouseName})` : "";
          return (
            <li key={item.catalogRowKey || item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-color)] px-2 py-1.5">
              <span className="min-w-0 flex-1 break-words text-sm">{item.printName || item.name} <span className="text-[var(--text-secondary)]">· {item.sku}{warehouse && ` · ${item.rowWarehouseName}`}</span></span>
              <button type="button" className={secondaryAction}
                disabled={lines.some((line) => line.itemId === item.id && line.warehouseId === item.rowWarehouseId)}
                aria-label={`Добавить ${item.sku}${warehouse} в КП`}
                onClick={() => add(item)}>Добавить</button>
            </li>
          );
        })}
      </ul> : null}
      {lines.length ? <ul aria-label="Позиции КП" className="grid gap-2">
        {lines.map((line, index) => (
          <li key={line.lineId} className="grid min-w-0 gap-2 rounded-lg border border-[var(--border-color)] p-2 text-sm sm:grid-cols-2">
            <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
              {line.manual ? <span className="text-[var(--text-secondary)]">Строка вручную</span> : (
                <strong className="min-w-0 max-w-full break-words">{line.name}{line.article ? ` · ${line.article}` : ""}</strong>
              )}
              <button type="button" className="rounded px-2 py-1 text-[var(--text-secondary)] underline"
                aria-label={`Удалить ${line.article || line.name || `строку ${index + 1}`} из КП`}
                onClick={() => onChange(lines.filter((item) => item.lineId !== line.lineId))}>Удалить</button>
            </div>
            {line.warehouseName ? <p className="text-xs text-[var(--text-secondary)] sm:col-span-2">Склад: {line.warehouseName}</p> : null}
            {line.manual ? <>
              <label className={fieldLabel}>Наименование
                <input aria-label={`Наименование, строка ${index + 1}`} className={control} value={line.name}
                  maxLength={300} onChange={(event) => edit(line.lineId, "name", event.target.value)} required />
              </label>
              <label className={fieldLabel}>Артикул
                <input aria-label={`Артикул, строка ${index + 1}`} className={control} value={line.article}
                  maxLength={120} onChange={(event) => edit(line.lineId, "article", event.target.value)} />
              </label>
            </> : null}
            {line.purchaseHint ? <p className="rounded-lg bg-[var(--page-bg)] px-2 py-1 text-xs text-[var(--text-secondary)] sm:col-span-2">{line.purchaseHint}</p> : null}
            <label className={fieldLabel}>Количество
              <input aria-label={`Количество, строка ${index + 1}`} className={control} type="number" step="any"
                value={line.qty} onChange={(event) => edit(line.lineId, "qty", event.target.value)} required />
            </label>
            <label className={fieldLabel}>Цена с НДС, ₽
              <input aria-label={`Цена с НДС, строка ${index + 1}`} className={control} type="number" min="0" step="0.01"
                placeholder="Клиентская цена" value={line.priceVat} onChange={(event) => edit(line.lineId, "priceVat", event.target.value)} required />
            </label>
            <label className={fieldLabel}>Срок
              <input aria-label={`Срок, строка ${index + 1}`} className={control} value={line.deliveryTime}
                maxLength={120} onChange={(event) => edit(line.lineId, "deliveryTime", event.target.value)} />
            </label>
            <label className={fieldLabel}>Примечание
              <input aria-label={`Примечание, строка ${index + 1}`} className={control} value={line.note}
                maxLength={500} onChange={(event) => edit(line.lineId, "note", event.target.value)} />
            </label>
          </li>
        ))}
      </ul> : <p className="text-sm text-[var(--text-secondary)]">Добавьте позиции из каталога или вручную.</p>}
    </section>
  );
}
