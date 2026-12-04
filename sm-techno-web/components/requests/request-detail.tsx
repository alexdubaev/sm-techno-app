'use client';

// Карточка заявки. Вынесена из request-board.tsx без изменения поведения; переделывает таск 03.
// Единственное отличие: переписка получает reloadList (отметка прочтения обновляет только список).
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { supplyDate } from '@/components/supply/supply-api';
import { withCompanyContext } from '@/lib/company-context';
import { MobileRequestHeader, mobileRequestPanel, useMobileRequestViewport, type MobileRequestTab, type RequestMessageId } from './mobile-request-header';
import { requestErrorMessage, requestsApi, requestUi } from './request-api';
import type { BoardProps, Client, Detail, RequestRecord, Stage } from './request-board';
import { ClientPicker } from './request-create-sheet';

const { field, button, primary, danger, panel, link } = requestUi;

const labels: Record<string, string> = {
  created: 'Создана заявка', stage_changed: 'Изменён этап', client_linked: 'Привязан клиент',
  archived: 'В архиве', transferred: 'Передана в снабжение', claimed: 'Принята в работу',
  answered: 'Получен ответ снабжения', deal_created: 'Создана сделка',
};

export function RequestDetail({ detail, stages, companyId, reload, reloadList, onDeleted, renderChat, renderDeal, backPath, backLabel, query, tab, messageId, unread, move, moving }: {
  backPath: string; backLabel: string; query: string; tab: MobileRequestTab; messageId?: RequestMessageId; unread?: number;
  detail: Detail; stages: Stage[]; companyId: string; reload: () => void; reloadList: () => void; onDeleted: () => void;
  move: (request: RequestRecord, stage: Stage) => Promise<boolean>; moving: boolean;
} & Pick<BoardProps, 'renderChat' | 'renderDeal'>) {
  const { request, events } = detail;
  const mobile = useMobileRequestViewport();
  const [summaryTarget, setSummaryTarget] = useState<HTMLDivElement | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const onAccessLost = useCallback(() => setUnavailable(true), []);
  const [client, setClient] = useState<Client | null>(null);
  const [action, setAction] = useState<'move' | 'archive' | 'client' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function mutate(path: string, method: string, payload?: object) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await requestsApi(`/${request.id}${path}`, method, payload);
      setAction(null);
      if (method === 'DELETE') onDeleted();
      else reload();
    } catch (error) {
      setError(requestErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  if (unavailable) return <div className={panel}>
    <p role="alert">Заявка недоступна.</p>
    <Link className={link} href={withCompanyContext(backPath, companyId)}>{backLabel}</Link>
  </div>;
  const stage = stages.find((stage) => stage.id === request.stage_id)?.name;
  const cardOnly = tab === 'card' ? 'grid' : 'hidden md:grid';
  return <article className="crm-panel crm-desktop-panel grid min-w-0 content-start gap-3 md:p-4">
    <div className="hidden md:block">
      <Link href={withCompanyContext(backPath, companyId)} className={link}>{backLabel}</Link>
      <h2 className="mt-2 text-xl font-bold [overflow-wrap:anywhere]">{request.title || request.contact_name}</h2>
      <p className="text-sm text-[var(--text-secondary)]">Заявка №{request.id} · {request.creator_name} · {stage}</p>
    </div>
    <MobileRequestHeader companyId={companyId} route="/requests" requestId={request.id} title={request.title || request.contact_name}
      client={request.client_name} phone={request.contact_phone} backPath={backPath} backLabel={backLabel}
      tab={tab} query={query} unread={unread} />
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
    <section aria-label="Карточка заявки" className={`${cardOnly} min-w-0 gap-3`}>
      <dl className={`grid gap-2 p-3 text-sm md:grid-cols-2 xl:grid-cols-1 ${mobileRequestPanel}`}>
        {stage && <div className="flex items-center justify-between gap-2 md:block">
          <dt className="font-semibold">Этап заявки</dt><dd className="text-right font-medium md:text-left md:font-normal">{stage}</dd>
        </div>}
        <div><dt className="font-semibold">Контакт</dt><dd className="[overflow-wrap:anywhere]">
          {request.contact_name}{request.contact_phone && <> · <a className={link} href={`tel:${request.contact_phone.replace(/[^\d+]/g, '')}`}>{request.contact_phone}</a></>}
        </dd></div>
        {request.client_name && <div><dt className="font-semibold">Клиент</dt><dd className="[overflow-wrap:anywhere]">{request.client_name}</dd></div>}
        <div><dt className="font-semibold">Дата заявки</dt><dd><time dateTime={request.created_at}>{supplyDate(request.created_at)}</time></dd></div>
        {request.archive_reason && <div><dt className="font-semibold">Причина архивации</dt><dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{request.archive_reason}</dd></div>}
      </dl>
      {mobile === false && <div ref={setSummaryTarget} />}
      {(request.can_write || request.can_delete) && <div className="flex flex-wrap gap-2">
        {request.can_write && <>
          <button className={button} type="button" onClick={() => setAction('move')}>Переместить</button>
          {!request.client_id && <button className={button} type="button" onClick={() => setAction('client')}>Привязать клиента</button>}
          <button className={button} type="button" onClick={() => setAction('archive')}>В архив</button>
        </>}
        {request.can_delete && <button className={danger} type="button" onClick={() => setAction('delete')}>Удалить</button>}
      </div>}
      {action && <form className="crm-panel grid max-w-lg gap-2 p-3" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        if (action === 'move') {
          const next = stages.find((item) => item.id === Number(data.get('stage')));
          if (next) void move(request, next).then((saved) => { if (saved) setAction(null); });
        }
        if (action === 'archive') void mutate('/archive', 'POST', { reason: data.get('reason') });
        if (action === 'client' && client) void mutate('/client', 'PATCH', { client_id: client.id });
        if (action === 'delete') void mutate('?confirm=true', 'DELETE');
      }}>
        {action === 'move' && <label className="grid gap-1 text-sm font-medium">Новый этап
          <select className={field} name="stage" defaultValue={request.stage_id}>{stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.name}</option>)}</select>
        </label>}
        {action === 'archive' && <label className="grid gap-1 text-sm font-medium">Причина архивации
          <textarea className={field} name="reason" required maxLength={2000} />
        </label>}
        {action === 'client' && <ClientPicker value={client} onChange={setClient} />}
        {action === 'delete' && <p className="text-sm">Удалить заявку №{request.id} вместе с историей и перепиской?</p>}
        <div className="flex flex-wrap gap-2">
          <button className={action === 'delete' ? danger : primary} type="submit" disabled={busy || moving || (action === 'client' && !client)}>{action === 'delete' ? 'Подтвердить удаление' : 'Подтвердить'}</button>
          <button className={button} type="button" onClick={() => setAction(null)}>Отмена</button>
        </div>
      </form>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {renderDeal?.({ request, reload })}
    </section>
    {mobile !== null && renderChat?.({
      request, reload: reloadList, mobileTab: mobile ? tab : undefined, messageId, summaryTarget: mobile ? null : summaryTarget, onAccessLost,
    })}
    </div>
    <section className={`${cardOnly} crm-panel p-3`}>
      <h3 className="font-semibold">История</h3>
      <ol className="mt-2 grid gap-2 text-sm">
        {events.map((event) => <li key={event.id} className="border-l-2 border-[var(--border-color)] pl-3">
          <p><strong>{labels[event.kind] ?? 'Изменение заявки'}</strong>{event.body && <span className="whitespace-pre-wrap [overflow-wrap:anywhere]"> · {event.body}</span>}</p>
          <p className="text-[var(--text-secondary)]">{event.actor_name} · <time dateTime={event.created_at}>{supplyDate(event.created_at)}</time></p>
        </li>)}
      </ol>
    </section>
  </article>;
}
