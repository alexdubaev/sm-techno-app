'use client';

// Позиции заявки: что менеджер выбрал в прайсе, цена с НДС и её источник, остаток на момент добавления,
// отметка «Нужна цена/условия» и закупочная цена от снабжения (подпись «Закупка (снабжение)»).
// Снабженец видит только строки, запрошенные у снабжения, без продажных цен.
import { useState } from 'react';
import { ApiRequestError } from '@/lib/api';
import { requestErrorMessage, requestsApi, requestUi } from './request-api';
import {
  formatQuantity, formatRubles, priceSourceLabel, type RequestLine, type RequestLines,
} from './request-lines-api';
import { useRequestData } from './use-request-data';

const { field, button, panel } = requestUi;

type Props = {
  requestId: number;
  companyId: string;
  /** Права на запись в заявку (создатель или администратор, заявка не в архиве). */
  canEdit: boolean;
  viewerRole?: string;
  /** Меняется при перезагрузке карточки: список позиций обновляется вместе с ней. */
  refreshKey?: string;
  /** Позиции изменились: карточка перечитывает заявку (счётчики, история). */
  onChanged?: () => void;
};

export function RequestLinesPanel({ requestId, companyId, canEdit, viewerRole, refreshKey = '', onChanged }: Props) {
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState('');
  const supplier = viewerRole === 'supplier';
  const result = useRequestData<RequestLines>(
    `/api/requests/${requestId}/lines?v=${encodeURIComponent(refreshKey)}`, revision, { keepPrevious: true },
  );
  const data = result?.data;
  const editable = canEdit && !supplier && data?.can_edit !== false;

  async function change(line: RequestLine, task: () => Promise<unknown>) {
    if (busy !== null) return;
    setBusy(line.id);
    setError('');
    try {
      await task();
      setRevision((value) => value + 1);
      onChanged?.();
    } catch (issue) {
      setError(requestErrorMessage(issue));
      // Позицию могли изменить или удалить в другой вкладке: показываем свежий список.
      if (issue instanceof ApiRequestError && issue.status >= 400 && issue.status < 500) setRevision((value) => value + 1);
    } finally {
      setBusy(null);
    }
  }
  const path = (line: RequestLine) => `/${requestId}/lines/${line.id}`;

  const lines = data?.lines ?? [];
  const needSupply = lines.filter((line) => line.needs_supply).length;
  return <section aria-label="Позиции заявки" className={`${panel} grid min-w-0 gap-3 p-3`}>
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 className="font-semibold">Позиции</h3>
      {!!lines.length && !supplier && <p className="text-xs text-[var(--text-secondary)]">
        Всего: {lines.length} · нужна цена или условия: {needSupply}
      </p>}
    </div>
    {!data && !result?.error && <output className="text-sm">Загружаем позиции…</output>}
    {result?.error && !data && <p role="alert" className="text-sm text-red-600">{result.error}</p>}
    {data && !lines.length && <p className="text-sm text-[var(--text-secondary)]">
      {supplier ? 'Позиций для снабжения нет.' : 'Позиций нет. Добавьте их на «Остатках» кнопкой «В заявку».'}
    </p>}
    {!!lines.length && <ul className="grid gap-2">
      {lines.map((line) => <li key={line.id} className="crm-control grid min-w-0 gap-2 p-3 text-sm">
        <div className="min-w-0">
          <p className="font-semibold [overflow-wrap:anywhere]">{line.name}</p>
          {(line.article || line.brand) && <p className="text-xs text-[var(--text-secondary)] [overflow-wrap:anywhere]">
            {[line.article, line.brand].filter(Boolean).join(' · ')}
          </p>}
        </div>
        <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
          <div className="flex justify-between gap-2 sm:block"><dt className="text-[var(--text-secondary)]">Количество</dt>
            <dd>{editable
              ? <LineQty line={line} disabled={busy !== null} onCommit={(qty) => void change(line, () => requestsApi(path(line), 'PATCH', { qty }, undefined, companyId))} />
              : `${formatQuantity(line.qty)}${line.unit_name ? ` ${line.unit_name}` : ''}`}</dd></div>
          {line.warehouse_name && <div className="flex justify-between gap-2 sm:block"><dt className="text-[var(--text-secondary)]">Склад</dt>
            <dd className="[overflow-wrap:anywhere]">{line.warehouse_name}</dd></div>}
          {line.stock_qty_snapshot !== null && <div className="flex justify-between gap-2 sm:block">
            <dt className="text-[var(--text-secondary)]">Остаток на момент добавления</dt><dd>{formatQuantity(line.stock_qty_snapshot)}</dd></div>}
          {!supplier && <div className="flex justify-between gap-2 sm:block"><dt className="text-[var(--text-secondary)]">Цена с НДС</dt>
            <dd>{line.sale_price_vat !== null && `${formatRubles(line.sale_price_vat)} · `}<span>{priceSourceLabel(line)}</span></dd></div>}
          {(supplier ? line.supply_purchase_price_vat !== null || line.supply_delivery_time || line.supply_note : line.supply_delivery_time) && <div className="sm:col-span-2">
            <dt className="text-[var(--text-secondary)]">{supplier ? 'Закупка (снабжение)' : 'Срок поставки'}</dt>
            <dd className="[overflow-wrap:anywhere]">
              {[
                supplier && line.supply_purchase_price_vat !== null && `${formatRubles(line.supply_purchase_price_vat)} с НДС`,
                line.supply_delivery_time,
                supplier && line.supply_note,
              ].filter(Boolean).join(' · ')}
            </dd></div>}
          {line.note && <div className="sm:col-span-2"><dt className="text-[var(--text-secondary)]">Примечание</dt>
            <dd className="[overflow-wrap:anywhere]">{line.note}</dd></div>}
        </dl>
        {!supplier && <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-5" checked={line.needs_supply} disabled={!editable || busy !== null}
              onChange={(event) => void change(line, () => requestsApi(path(line), 'PATCH', { needs_supply: event.target.checked }, undefined, companyId))} />
            Нужна цена/условия
          </label>
          {editable && <button type="button" className={button} disabled={busy !== null} aria-label={`Удалить позицию ${line.name}`}
            onClick={() => void change(line, () => requestsApi(path(line), 'DELETE', undefined, undefined, companyId))}>Удалить</button>}
        </div>}
      </li>)}
    </ul>}
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
  </section>;
}

/** Количество сохраняется при выходе из поля или по Enter, и только если оно изменилось и корректно. */
function LineQty({ line, disabled, onCommit }: { line: RequestLine; disabled: boolean; onCommit: (qty: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? String(line.qty).replace('.', ',');
  const parsed = Number(shown.replace(',', '.'));
  const valid = shown.trim() !== '' && Number.isFinite(parsed) && parsed > 0 && parsed <= 1_000_000;
  function commit() {
    if (text !== null && valid && parsed !== line.qty) onCommit(parsed);
    setText(null);
  }
  return <input className={`${field} w-28`} inputMode="decimal" aria-label={`Количество: ${line.name}`} value={shown} disabled={disabled}
    aria-invalid={text !== null && !valid} onChange={(event) => setText(event.target.value)} onBlur={commit}
    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }} />;
}
