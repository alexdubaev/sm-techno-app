'use client';

// Шторка «Клиент согласился»: строки КП с флажком и количеством. Согласие — отдельная запись, КП не меняется.
import { useRef, useState, type SubmitEvent } from 'react';

import { CrmSheet } from '@/components/crm/crm-sheet';
import { formatOfferMoney } from '@/components/offers/offer-journal-cards';
import { requestErrorMessage, requestUi } from '@/components/requests/request-api';
import { operationKey } from '@/components/supply/request-chat';
import { acceptCommercialOffer } from '@/lib/api';
import type { CommercialOfferLine, OfferAcceptanceState } from '@/lib/types';

export const formatQty = (value: number) =>
  new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 }).format(Number.isFinite(value) ? value : 0);

type Props = {
  open: boolean;
  onClose: () => void;
  offerId: number;
  offerNumber: string;
  lines: CommercialOfferLine[];
  companyId?: string;
  onDone: (state: OfferAcceptanceState) => void;
};

export function AcceptanceSheet(props: Props) {
  return props.open ? <AcceptanceBody {...props} /> : null;
}

type Row = { checked: boolean; qty: string };

/** Количество из поля ввода: запятая или точка, только число больше нуля. */
function parseQty(raw: string) {
  const value = Number(raw.trim().replace(',', '.'));
  return raw.trim() !== '' && Number.isFinite(value) ? value : NaN;
}

function AcceptanceBody({ open, onClose, offerId, offerNumber, lines, companyId, onDone }: Props) {
  const [rows, setRows] = useState<Record<number, Row>>(() =>
    Object.fromEntries(lines.map((line) => [line.id, { checked: true, qty: String(line.qty) }])));
  const [note, setNote] = useState('');
  // Ключ операции живёт, пока шторка открыта: повтор после обрыва записывает то же согласие.
  const [key] = useState(() => operationKey('acc-'));
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const problems = new Map<number, string>();
  for (const line of lines) {
    const row = rows[line.id];
    if (!row?.checked) continue;
    const qty = parseQty(row.qty);
    if (!(qty > 0)) problems.set(line.id, 'Укажите количество больше нуля');
    else if (qty > line.qty) problems.set(line.id, `Не больше ${formatQty(line.qty)}, как в КП`);
  }
  const selected = lines.filter((line) => rows[line.id]?.checked);

  const update = (id: number, patch: Partial<Row>) => {
    setError('');
    setRows((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  };

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current) return;
    if (!selected.length) { setError('Отметьте хотя бы одну строку.'); return; }
    if (problems.size) { setError('Исправьте количество в отмеченных строках.'); return; }
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const state = await acceptCommercialOffer(offerId, {
        operationKey: key,
        lines: selected.map((line) => ({ lineId: line.id, qty: parseQty(rows[line.id].qty) })),
        note: note.trim(),
      }, companyId);
      onDone(state);
      onClose();
    } catch (failure) {
      setError(requestErrorMessage(failure));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  const formId = `accept-${offerId}`;
  return <CrmSheet open={open} onClose={() => { if (!busy) onClose(); }} title="Клиент согласился" size="full" closeDisabled={busy}
    footer={<button type="submit" form={formId} className={`${requestUi.primary} w-full`} disabled={busy || !selected.length || problems.size > 0}>
      {busy ? 'Сохраняем…' : 'Записать согласие'}
    </button>}>
    <form id={formId} className="grid gap-3" onSubmit={(event) => void submit(event)}>
      <p className="text-sm">
        КП {offerNumber}. Отметьте строки и количество, с которыми клиент согласился. КП и его строки не меняются, счёт не создаётся.
      </p>
      <ul className="grid gap-2">
        {lines.map((line) => {
          const row = rows[line.id];
          const problem = problems.get(line.id);
          return <li key={line.id} className="crm-panel grid min-w-0 gap-2 p-3">
            <label className="flex min-w-0 items-start gap-2 text-sm font-medium">
              <input type="checkbox" className="mt-1 size-5 shrink-0" checked={row.checked} disabled={busy}
                aria-label={`Строка ${line.rowNo}: ${line.name}`}
                onChange={(event) => update(line.id, { checked: event.target.checked })} />
              <span className="min-w-0 break-words">
                {line.rowNo}. {line.name}
                <span className="block text-xs font-normal text-[var(--text-secondary)]">
                  {line.article ? `${line.article} · ` : ''}в КП {formatQty(line.qty)} × {formatOfferMoney(line.priceVat)}
                  {line.warehouseName ? ` · ${line.warehouseName}` : ''}
                </span>
              </span>
            </label>
            <label className="grid gap-1 text-xs font-medium">Согласованное количество
              <input className={requestUi.field} inputMode="decimal" value={row.qty} disabled={busy || !row.checked}
                aria-label={`Количество, строка ${line.rowNo}`} aria-invalid={Boolean(problem)}
                onChange={(event) => update(line.id, { qty: event.target.value })} />
            </label>
            {problem && <p role="alert" className="text-xs font-medium text-[var(--crm-overdue-text)]">{problem}</p>}
          </li>;
        })}
      </ul>
      <label className="grid gap-1 text-sm font-medium">Комментарий (необязательно)
        <textarea className={requestUi.field} rows={2} maxLength={500} value={note} disabled={busy}
          onChange={(event) => setNote(event.target.value)} />
      </label>
      {error && <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text)]">{error}</p>}
    </form>
  </CrmSheet>;
}
