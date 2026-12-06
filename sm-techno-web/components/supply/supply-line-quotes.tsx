'use client';

// Цены снабжения по строкам в ответе менеджеру: закупочная цена с НДС, срок и примечание по каждой запрошенной
// позиции. У заявки без позиций — одна строка «Цена по заявке». Уходит полем `line_quotes` ответа.
import { formatQuantity, type RequestLine } from '@/components/requests/request-lines-api';
import { requestUi } from '@/components/requests/request-api';

const { field } = requestUi;

export type QuoteDraft = { price: string; time: string; note: string };
/** Ключ — id позиции или `order` для цены по заявке целиком. */
export type QuotesDraft = Record<string, QuoteDraft>;
export const ORDER_QUOTE = 'order';

export type LineQuote = { line_id: number | null; purchase_price_vat: number | null; delivery_time: string; note: string };

const empty: QuoteDraft = { price: '', time: '', note: '' };

function filled(quote: QuoteDraft | undefined) {
  return Boolean(quote && (quote.price.trim() || quote.time.trim() || quote.note.trim()));
}

/** Стабильная подпись заполненных цен: по ней сверяется попытка отправки. Пусто, если цен нет. */
export function quotesSignature(quotes: QuotesDraft | undefined) {
  const entries = Object.entries(quotes ?? {}).filter(([, quote]) => filled(quote)).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? JSON.stringify(entries) : '';
}

export function parsePrice(text: string) {
  const value = Number(text.trim().replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Тело `line_quotes` или текст ошибки. Строки без данных пропускаются. */
export function buildLineQuotes(lines: RequestLine[], quotes: QuotesDraft | undefined): { quotes: LineQuote[] } | { error: string } {
  const keys = lines.length ? lines.map((line) => String(line.id)) : [ORDER_QUOTE];
  const result: LineQuote[] = [];
  for (const key of keys) {
    const quote = quotes?.[key];
    if (!quote || !filled(quote)) continue;
    const price = quote.price.trim() ? parsePrice(quote.price) : null;
    if (quote.price.trim() && price === null) return { error: 'Закупочная цена — число не меньше нуля.' };
    result.push({
      line_id: key === ORDER_QUOTE ? null : Number(key), purchase_price_vat: price,
      delivery_time: quote.time.trim(), note: quote.note.trim(),
    });
  }
  return { quotes: result };
}

export function SupplyLineQuotes({ lines, value, onChange, disabled = false }: {
  /** Позиции, запрошенные у снабжения (сервер отдаёт снабженцу только их). Пусто — цена по заявке. */
  lines: RequestLine[]; value: QuotesDraft; onChange: (value: QuotesDraft) => void; disabled?: boolean;
}) {
  const rows = lines.length
    ? lines.map((line) => ({ key: String(line.id), title: line.name, caption: [line.article, line.brand, `${formatQuantity(line.qty)}${line.unit_name ? ` ${line.unit_name}` : ''}`].filter(Boolean).join(' · '), label: line.name }))
    : [{ key: ORDER_QUOTE, title: 'Цена по заявке (закупка, с НДС)', caption: '', label: 'заявке' }];
  function edit(key: string, patch: Partial<QuoteDraft>) {
    onChange({ ...value, [key]: { ...empty, ...value[key], ...patch } });
  }
  return <fieldset className="grid min-w-0 gap-2" disabled={disabled}>
    <legend className="mb-1 text-sm font-medium">Цены и сроки</legend>
    {rows.map((row) => {
      const quote = value[row.key] ?? empty;
      return <fieldset key={row.key} aria-label={`Цена: ${row.title}`} className="crm-control grid min-w-0 gap-2 p-3 text-sm">
        <div className="min-w-0">
          <p className="font-semibold [overflow-wrap:anywhere]">{row.title}</p>
          {row.caption && <p className="text-xs text-[var(--text-secondary)] [overflow-wrap:anywhere]">{row.caption}</p>}
        </div>
        <label className="grid gap-1 text-xs font-medium">Закупочная цена с НДС
          <input className={field} inputMode="decimal" autoComplete="off" value={quote.price} aria-label={`Закупочная цена с НДС: ${row.label}`}
            onChange={(event) => edit(row.key, { price: event.target.value })} />
        </label>
        <label className="grid gap-1 text-xs font-medium">Срок
          <input className={field} maxLength={120} value={quote.time} aria-label={`Срок: ${row.label}`}
            onChange={(event) => edit(row.key, { time: event.target.value })} />
        </label>
        <label className="grid gap-1 text-xs font-medium">Примечание
          <input className={field} maxLength={500} value={quote.note} aria-label={`Примечание: ${row.label}`}
            onChange={(event) => edit(row.key, { note: event.target.value })} />
        </label>
      </fieldset>;
    })}
  </fieldset>;
}
