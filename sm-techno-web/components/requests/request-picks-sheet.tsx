'use client';

// «Выбранные позиции»: кнопка «В заявку · N» и шторка, где менеджер задаёт количество, клиента и заявку.
// Наличие не резервируется. Цену показывает сервер по тому же правилу, что и при добавлении (useLinePrices).
import { type SubmitEvent, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/components/auth-provider';
import { CrmSheet } from '@/components/crm/crm-sheet';
import { withCompanyNavigation } from '@/lib/company-context';
import { isValidQty, newOperationKey, usePicks, type RequestPick } from '@/lib/request-picks';
import { requestErrorMessage, requestsApi, requestUi } from './request-api';
import type { Client, RequestRecord } from './request-board';
import { ClientPicker } from './request-create-sheet';
import { formatQuantity, formatRubles, type RequestLineInput, type RequestLinePrice } from './request-lines-api';
import { useLinePrices } from './use-line-prices';
import { useRequestData } from './use-request-data';

const { field, button, primary } = requestUi;
const NEW_REQUEST = 'new';

/** Кнопки «В заявку» видят администратор и менеджер. Наблюдателю и снабженцу выбор позиций не нужен. */
export function useRequestPickActions() {
  const { companyId, user, company } = useAuth();
  const canPick = Boolean(companyId && user && (company?.role === 'admin' || company?.role === 'manager'));
  // Пока компания не известна, хук работает с пустым ключом и ничего не пишет: add вызывают только при canPick.
  const { add, picks } = usePicks(companyId ?? '', user?.id ?? 0);
  return { canPick, add, picks };
}

export function RequestPicksButton({ stockMobile = false }: { stockMobile?: boolean } = {}) {
  const { companyId, user } = useAuth();
  const { canPick } = useRequestPickActions();
  if (!canPick || !companyId || !user) return null;
  return <PicksEntry key={`${companyId}:${user.id}`} companyId={companyId} userId={user.id} stockMobile={stockMobile} />;
}

function PicksEntry({ companyId, userId, stockMobile }: { companyId: string; userId: number; stockMobile: boolean }) {
  const { picks } = usePicks(companyId, userId);
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={`${button} gap-2${stockMobile ? ' max-md:min-h-11' : ''}`} onClick={() => setOpen(true)}>
      {stockMobile && picks.length > 0 ? <>
        <span className="md:hidden">Выбрано: {picks.length}</span>
        <span className="hidden md:inline">В заявку · {picks.length}</span>
      </> : picks.length ? `В заявку · ${picks.length}` : 'В заявку'}
    </button>
    {open && <RequestPicksSheet companyId={companyId} userId={userId} onClose={() => setOpen(false)} />}
  </>;
}

function priceText(price: RequestLinePrice | undefined, loading: boolean) {
  if (price && !price.error) return price.sale_price_vat ? `${formatRubles(price.sale_price_vat)} с НДС` : 'Цены нет';
  return loading ? 'Проверяем цену…' : 'Цену проверим при добавлении';
}

function warnings(pick: RequestPick, price: RequestLinePrice | undefined) {
  const result: string[] = [];
  if (price?.error) result.push(price.error);
  else if (price && !price.sale_price_vat) result.push('Цены нет — уйдёт в снабжение');
  if (pick.stockQty !== null && pick.qty > pick.stockQty) result.push('Больше остатка на момент выбора');
  return result;
}

type Attempt = { signature: string; key: string };

export function RequestPicksSheet({ companyId, userId, onClose }: { companyId: string; userId: number; onClose: () => void }) {
  const router = useRouter();
  const { picks, update, remove, clear } = usePicks(companyId, userId);
  const [client, setClient] = useState<Client | null>(null);
  const [target, setTarget] = useState(NEW_REQUEST);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const attempt = useRef<Attempt>(null);
  const existing = useRequestData<{ requests: RequestRecord[] }>(
    client ? `/api/requests?client_id=${client.id}` : null, 0,
  );
  const writable = (existing?.data?.requests ?? []).filter((request) => request.can_write && !request.archived_at);
  const chosen = target === NEW_REQUEST ? null : writable.find((request) => String(request.id) === target) ?? null;
  // Выбранная заявка пропала из списка (например, ушла в архив): возвращаемся к «Новой заявке».
  const targetId = chosen ? target : NEW_REQUEST;
  const valid = picks.length > 0 && picks.every((pick) => isValidQty(pick.qty));
  const preview = useLinePrices(picks.map((pick) => ({
    key: pick.key, source: pick.source, item_id: pick.itemId, warehouse_id: pick.warehouseId, qty: pick.qty,
  })), companyId);
  const loadingPrices = preview.prices === null && !preview.failed;

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || !client || !valid) return;
    const lines: RequestLineInput[] = picks.map((pick) => ({
      source: pick.source, item_id: pick.itemId, warehouse_id: pick.warehouseId, qty: pick.qty,
    }));
    // Один ключ на попытку: повтор того же содержимого не дублирует позиции, изменённый выбор получает новый ключ.
    const signature = JSON.stringify([client.id, targetId, lines]);
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: newOperationKey() };
    const operationKey = attempt.current.key;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      let id: number;
      if (chosen) {
        await requestsApi(`/${chosen.id}/lines`, 'POST', { operation_key: operationKey, lines }, undefined, companyId);
        id = chosen.id;
      } else {
        const created = await requestsApi<{ request: RequestRecord }>('', 'POST', {
          client_id: client.id, contact_name: '', title: '', operation_key: operationKey, lines,
        }, undefined, companyId);
        id = created.request.id;
      }
      attempt.current = null;
      clear();
      onClose();
      router.push(withCompanyNavigation(`/requests?request=${id}`, companyId));
    } catch (issue) {
      setError(requestErrorMessage(issue));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const footer = picks.length ? <div className="grid w-full gap-2 sm:flex sm:justify-end">
    <button className={`${primary} w-full sm:w-auto`} type="submit" form="request-picks-form" disabled={busy || !client || !valid} aria-busy={busy}>
      {busy ? 'Добавляем…' : 'Добавить в заявку'}
    </button>
    <button className={`${button} w-full sm:w-auto`} type="button" disabled={busy} onClick={onClose}>Закрыть</button>
  </div> : undefined;

  return <CrmSheet open onClose={() => { if (!busy) onClose(); }} closeDisabled={busy} title="Выбранные позиции" footer={footer}>
    {!picks.length ? <div className="grid gap-2 text-sm">
      <p>Выбранных позиций нет.</p>
      <p className="text-[var(--text-secondary)]">
        Добавляйте их кнопкой «В заявку» на «Остатках», в «Работе с прайсом» или «Каталоге товаров» и в «Расценке остатков».
      </p>
    </div> : <form id="request-picks-form" className="grid min-w-0 gap-3" onSubmit={(event) => void submit(event)}>
      <ul className="grid gap-2" aria-label="Выбранные позиции">
        {picks.map((pick) => { const price = preview.prices?.get(pick.key); const name = price?.name || pick.name; return <li key={pick.key} className="crm-panel grid min-w-0 gap-2 p-3 text-sm">
          <div className="min-w-0">
            <p className="font-semibold [overflow-wrap:anywhere]">{name}</p>
            <p className="text-xs text-[var(--text-secondary)] [overflow-wrap:anywhere]">
              {[pick.article, pick.brand, pick.warehouseName && `Склад: ${pick.warehouseName}`].filter(Boolean).join(' · ')}
            </p>
            <p className="text-xs text-[var(--text-secondary)]">
              {priceText(price, loadingPrices)}
              {pick.stockQty !== null && ` · Остаток: ${formatQuantity(pick.stockQty)}`}
            </p>
          </div>
          {warnings(pick, price).map((text) => <p key={text} className="text-xs font-medium text-amber-800">{text}</p>)}
          <div className="flex items-end gap-2">
            <QtyInput value={pick.qty} disabled={busy} label={`Количество: ${name}`} onCommit={(qty) => update(pick.key, qty)} />
            <button type="button" className={button} disabled={busy} aria-label={`Убрать ${name}`} onClick={() => remove(pick.key)}>Убрать</button>
          </div>
        </li>; })}
      </ul>
      <p className="text-xs text-[var(--text-secondary)]">Наличие не резервируется и подтверждается отдельно.</p>
      <ClientPicker value={client} onChange={(selected) => { setClient(selected); setTarget(NEW_REQUEST); }} />
      {client && <fieldset className="grid gap-2" disabled={busy}>
        <legend className="mb-1 text-sm font-medium">Куда добавить</legend>
        <label className="crm-control flex min-h-11 items-center gap-2 px-3 text-sm">
          <input type="radio" name="request-target" value={NEW_REQUEST} checked={targetId === NEW_REQUEST} onChange={() => setTarget(NEW_REQUEST)} />
          Новая заявка
        </label>
        {writable.map((request) => <label key={request.id} className="crm-control flex min-h-11 items-center gap-2 px-3 text-sm">
          <input type="radio" name="request-target" value={String(request.id)} checked={targetId === String(request.id)}
            onChange={() => setTarget(String(request.id))} />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            Заявка №{request.request_number ?? request.id}{request.title ? ` · ${request.title}` : ''}
          </span>
        </label>)}
        {existing?.error && <p role="alert" className="text-sm text-red-600">{existing.error}</p>}
      </fieldset>}
      {!client && <p className="text-xs text-[var(--text-secondary)]">Выберите клиента, чтобы добавить позиции в заявку.</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </form>}
  </CrmSheet>;
}

/** Количество правится текстом и сохраняется при выходе из поля: пока вводят «2,», выбор не трогаем. */
function QtyInput({ value, label, disabled, onCommit }: { value: number; label: string; disabled: boolean; onCommit: (qty: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? String(value).replace('.', ',');
  const parsed = Number(shown.replace(',', '.'));
  return <label className="grid gap-1 text-xs font-medium">Количество
    <input className={`${field} w-28`} inputMode="decimal" aria-label={label} value={shown} disabled={disabled}
      aria-invalid={text !== null && !isValidQty(parsed)} onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        if (text !== null && isValidQty(parsed)) onCommit(parsed);
        setText(null);
      }} />
  </label>;
}
