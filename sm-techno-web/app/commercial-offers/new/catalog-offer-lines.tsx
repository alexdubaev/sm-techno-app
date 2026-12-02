"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { control, fieldLabel, secondaryAction } from "@/components/documents/document-ui";
import { fetchStockCatalog } from "@/lib/api";
import { withCompanyNavigation } from "@/lib/company-context";
import type { CommercialOfferDraftLine, StockItem } from "@/lib/types";

export type EditableOfferLine = Omit<CommercialOfferDraftLine, "qty" | "priceVat"> & {
  qty: string;
  priceVat: string;
};

type Props = {
  companyId: string | null;
  lines: EditableOfferLine[];
  onChange: (lines: EditableOfferLine[]) => void;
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
        .then(({ items }) => { if (active) setItems([...new Map(items.map((item) => [item.id, item])).values()]); })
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
    onChange([...lines, {
      lineId: crypto.randomUUID(), itemId: item.id, article: item.sku, name: item.printName || item.name,
      brand: item.categoryName, qty: "1", priceVat: item.price > 0 ? String(item.price) : "",
      warehouseId: null, warehouseName: "", deliveryTime: "", note: "",
    }]);
  }

  function edit(lineId: string, field: "qty" | "priceVat", value: string) {
    onChange(lines.map((line) => line.lineId === lineId ? { ...line, [field]: value } : line));
  }

  return (
    <section className="grid min-w-0 content-start gap-3 rounded-[14px] border border-[var(--border-color)] bg-[var(--page-bg)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Позиции из каталога</h2>
        <Link href={withCompanyNavigation("/stock", companyId)} className="text-sm underline underline-offset-2">Открыть каталог</Link>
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
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-color)] px-2 py-1.5">
            <span className="min-w-0 flex-1 break-words text-sm">{item.printName || item.name} <span className="text-[var(--text-secondary)]">· {item.sku}</span></span>
            <button type="button" className={secondaryAction}
              disabled={lines.some((line) => line.itemId === item.id)} aria-label={`Добавить ${item.sku} в КП`}
              onClick={() => add(item)}>Добавить</button>
          </li>
        ))}
      </ul> : null}
      {lines.length ? <ul aria-label="Позиции КП" className="grid gap-2">
        {lines.map((line, index) => (
          <li key={line.lineId} className="grid min-w-0 gap-2 rounded-lg border border-[var(--border-color)] p-2 text-sm sm:grid-cols-2">
            <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
              <strong className="min-w-0 max-w-full break-words">{line.name} · {line.article}</strong>
              <button type="button" className="rounded px-2 py-1 text-[var(--text-secondary)] underline"
                aria-label={`Удалить ${line.article} из КП`}
                onClick={() => onChange(lines.filter((item) => item.lineId !== line.lineId))}>Удалить</button>
            </div>
            <label className={fieldLabel}>Количество
              <input aria-label={`Количество, строка ${index + 1}`} className={control} type="number" step="any"
                value={line.qty} onChange={(event) => edit(line.lineId, "qty", event.target.value)} required />
            </label>
            <label className={fieldLabel}>Цена с НДС, ₽
              <input aria-label={`Цена с НДС, строка ${index + 1}`} className={control} type="number" min="0" step="0.01"
                value={line.priceVat} onChange={(event) => edit(line.lineId, "priceVat", event.target.value)} required />
            </label>
          </li>
        ))}
      </ul> : null}
    </section>
  );
}
