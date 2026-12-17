'use client';

// Карточка заявки менеджера: заголовок, номер и этап чипами, степпер «Создана → Снабжение → Ответ → Сделка»,
// ответ снабжения на «Карточке», одна липкая основная кнопка по состоянию и меню «⋯» для редких действий.
// Состояние снабжения и права (can_*) приходят из переписки через RequestChatBridgeContext.
import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, MoreHorizontal } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { MarkSentSheet } from '@/components/crm/action-queue/offer-action-sheets';
import { CrmSheet } from '@/components/crm/crm-sheet';
import { SupplyAnswerCard } from '@/components/supply/mobile-request-chat';
import {
  DuePicker, dueError, localInputValue, noDue, operationKey, RequestActionBar, RequestChatBridgeContext,
  type DueChoice, type RequestChatBridge, type RequestThreadState,
} from '@/components/supply/request-chat';
import { supplyDate } from '@/components/supply/supply-api';
import { ApiRequestError, downloadApiFile } from '@/lib/api';
import type { OfferStage } from '@/lib/types';
import { withCompanyContext, withCompanyNavigation } from '@/lib/company-context';
import { MobileRequestHeader, mobileRequestPanel, useMobileRequestViewport, type MobileRequestTab, type RequestMessageId } from './mobile-request-header';
import { requestErrorMessage, requestsApi, requestUi } from './request-api';
import type { BoardProps, Client, Detail, RequestRecord, Stage } from './request-board';
import { ClientPicker } from './request-create-sheet';
import { DraftDetails } from '@/components/incoming-mail/incoming-mail-workspace';
import { RequestLinesPanel } from './request-lines';
import { RequestOffersPanel } from './request-offers';
import { dueView, managerStatus, parseServerDate, type SupplyKey } from './request-status';
import { DueBadge, RequestStatusChip } from './request-status-chip';

const { field, button, primary, danger, panel, link } = requestUi;
const menuItem = 'crm-control flex min-h-11 w-full items-center px-3 text-left text-sm font-semibold';
const iconButton = 'crm-control grid size-11 shrink-0 place-items-center';
const chip = 'crm-badge crm-badge--neutral inline-flex min-h-6 items-center rounded-full px-2 py-0.5 text-xs font-semibold';

const labels: Record<string, string> = {
  created: 'Создана заявка', stage_changed: 'Изменён этап', client_linked: 'Привязан клиент',
  archived: 'В архиве', transferred: 'Передана в снабжение', claimed: 'Принята в работу',
  answered: 'Получен ответ снабжения', deal_created: 'Создана сделка',
  released: 'Снабжение сняло заявку с себя', reopened: 'Запрошен повторный ответ', due_changed: 'Изменён срок ответа',
  restored: 'Возвращена из архива',
  lines_added: 'Добавлены позиции', line_changed: 'Изменена позиция', line_removed: 'Удалена позиция',
  offer_created: 'Создано КП', offer_sent: 'КП отмечено отправленным', offer_emailed: 'КП отправлено по почте', offer_accepted: 'Клиент согласился по КП',
};

const steps = ['Создана', 'Снабжение', 'Ответ', 'Сделка'] as const;

/** Текущий шаг степпера: 0 — создана, 1 — в снабжении, 2 — ответ получен, 3 — сделка создана. */
export function requestStep(status: SupplyKey, hasDeal: boolean): 0 | 1 | 2 | 3 {
  if (hasDeal) return 3;
  if (status === 'answered') return 2;
  return status === 'pending' || status === 'claimed' ? 1 : 0;
}

export type ManagerActionInput = {
  status: SupplyKey; archived: boolean; canWrite: boolean; canHandoff: boolean; canChat: boolean;
  clientLinked: boolean; hasDeal: boolean; unread: number; answerUnread: boolean;
  /** Позиции и КП заявки. Не заданы (старый ответ API) — «Создать КП» не предлагается. */
  lineCount?: number; linesNeedSupply?: number; offerCount?: number;
  /** Стадия последнего КП заявки: «draft» — КП не отправлено, главная кнопка «Отметить отправку». */
  latestOfferStage?: OfferStage;
  /** Сервер: почему «Создать КП» не пройдёт (нет доступа к клиенту и т. п.); undefined — данных нет. */
  offerBlocked?: boolean;
};
export type ManagerAction = { kind: 'handoff' | 'reply' | 'answer' | 'deal' | 'offer' | 'markSent'; label: string };

/**
 * Единственная основная кнопка: «Создать КП» / «Отправить в снабжение» / «Ответить снабжению (N)» / «Открыть ответ» / «Создать сделку».
 * «Создать КП»: после ответа снабжения и до передачи, если все позиции с ценой; для заявки с клиентом и без КП.
 */
export function managerPrimaryAction(input: ManagerActionInput): ManagerAction | null {
  if (input.archived) return null;
  const offer: ManagerAction | null = input.canWrite && input.clientLinked && input.offerCount === 0 && !input.offerBlocked
    ? { kind: 'offer', label: 'Создать КП' } : null;
  const markSent: ManagerAction | null = input.canWrite && (input.offerCount ?? 0) > 0 && input.latestOfferStage === 'draft'
    ? { kind: 'markSent', label: 'Отметить отправку' } : null;
  if (input.status === 'none') {
    if (markSent) return markSent;
    if (offer && (input.lineCount ?? 0) > 0 && (input.linesNeedSupply ?? 0) === 0) return offer;
    return input.canHandoff ? { kind: 'handoff', label: 'Отправить в снабжение' } : null;
  }
  if (input.status === 'answered') {
    if (input.answerUnread) return { kind: 'answer', label: 'Открыть ответ' };
    if (offer) return offer;
    if (markSent) return markSent;
    if (!input.hasDeal && input.canWrite && input.clientLinked) return { kind: 'deal', label: 'Создать сделку' };
    // Сделка уже есть или без клиента невозможна: остаётся ответить на новые сообщения снабжения.
    if (!(input.unread > 0 && input.canChat)) return null;
  }
  if (!input.canChat) return null;
  return { kind: 'reply', label: input.unread > 0 ? `Ответить снабжению (${input.unread})` : 'Ответить снабжению' };
}

export function RequestStepper({ current }: { current: number }) {
  return <ol aria-label="Ход заявки" className="grid grid-cols-4 gap-1">
    {steps.map((label, index) => {
      const done = index < current || (index === current && index === steps.length - 1);
      const active = index === current;
      return <li key={label} aria-current={active ? 'step' : undefined} data-state={done ? 'done' : active ? 'current' : 'todo'}
        className={`grid min-w-0 justify-items-center gap-1 text-center text-xs font-semibold
          ${index <= current ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
        <span aria-hidden className={`h-1.5 w-full rounded-full ${index <= current ? 'bg-[var(--brand-yellow)]' : 'bg-[var(--crm-track)]'}`} />
        <span className="flex max-w-full items-center gap-1 truncate">{done && <Check className="size-3.5 shrink-0" aria-hidden />}{label}</span>
      </li>;
    })}
  </ol>;
}

type Sheet = 'menu' | 'move' | 'client' | 'due' | 'reopen' | 'archive' | 'delete';
const sheetTitles: Record<Sheet, string> = {
  menu: 'Действия с заявкой', move: 'Переместить заявку', client: 'Привязать клиента', due: 'Изменить срок ответа',
  reopen: 'Запросить повторно', archive: 'Архивировать заявку', delete: 'Удалить заявку',
};

function supplyKeyOf(thread: RequestThreadState['thread']): SupplyKey {
  const supply = thread?.supply;
  if (!supply) return 'none';
  if (supply.answered_at) return 'answered';
  return supply.claimed_at || supply.assignee_name ? 'claimed' : 'pending';
}

export function RequestDetail({ detail, listed, stages, companyId, reload, reloadList, onDeleted, renderChat, renderDeal, backPath, backLabel, query, tab, messageId, unread, move, moving, moveError }: {
  backPath: string; backLabel: string; query: string; tab: MobileRequestTab; messageId?: RequestMessageId; unread?: number;
  detail: Detail; stages: Stage[]; companyId: string; reload: () => void; reloadList: () => void; onDeleted: () => void;
  move: (request: RequestRecord, stage: Stage) => Promise<boolean>; moving: boolean; moveError: string;
  /** Запись заявки из списка: статус снабжения, непрочитанный ответ, первое непрочитанное сообщение. */
  listed?: RequestRecord;
} & Pick<BoardProps, 'renderChat' | 'renderDeal'>) {
  const { request, events } = detail;
  const { company, user } = useAuth();
  const mobile = useMobileRequestViewport();
  const [summaryTarget, setSummaryTarget] = useState<HTMLDivElement | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const onAccessLost = useCallback(() => setUnavailable(true), []);
  const [threadState, setThreadState] = useState<RequestThreadState>();
  const lineCount = request.line_count ?? listed?.line_count;
  const linesNeedSupply = request.lines_need_supply ?? listed?.lines_need_supply;
  const offerCount = request.offer_count ?? listed?.offer_count;
  const latestOffer = request.latest_offer ?? listed?.latest_offer ?? null;
  const bridge = useMemo<RequestChatBridge>(() => ({
    report: setThreadState, reloadDetail: reload,
    lines: lineCount ? { total: lineCount, needSupply: linesNeedSupply ?? 0 } : undefined,
  }), [reload, lineCount, linesNeedSupply]);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [markSentOpen, setMarkSentOpen] = useState(false);
  const [client, setClient] = useState<Client | null>(null);
  const [due, setDue] = useState<DueChoice>(noDue);
  const [reopenText, setReopenText] = useState('');
  const [reopenAnswerId, setReopenAnswerId] = useState<number | null>(null);
  const [reopenConflict, setReopenConflict] = useState(false);
  const reopenAttempt = useRef<{ answerId: number; body: string; key: string }>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sheetError, setSheetError] = useState('');
  const handoffRequested = useRef(new URLSearchParams(query).get('handoff') === '1');

  const thread = threadState?.thread;
  const status: SupplyKey = thread ? supplyKeyOf(thread) : listed?.supply_status ?? 'none';
  const archived = Boolean(request.archived_at);
  const mailDraft = request.creator_user_id === user?.id ? request.mail_draft : undefined;
  const reviewingMail = mailDraft?.status === 'review';
  const hasDeal = events.some((event) => event.kind === 'deal_created');
  const unreadCount = unread ?? listed?.unread_count ?? 0;
  const answerUnread = status === 'answered' && (listed ? Boolean(listed.answer_unread) : unreadCount > 0);
  const action = managerPrimaryAction({
    status, archived, canWrite: request.can_write, canHandoff: thread?.can_handoff ?? false, canChat: thread?.can_chat ?? false,
    clientLinked: request.client_id !== null, hasDeal, unread: unreadCount, answerUnread, lineCount, linesNeedSupply, offerCount,
    latestOfferStage: latestOffer?.stage, offerBlocked: request.offer_create_blocker !== undefined && request.offer_create_blocker !== null,
  });
  const statusView = managerStatus({
    supply_status: status, assignee_name: thread?.supply?.assignee_name ?? listed?.assignee_name, answer_unread: answerUnread,
  });
  const dueBadge = dueView(thread ? thread.supply?.due_at : listed?.due_at, status === 'answered');
  const answer = status === 'answered' ? threadState?.answer : undefined;
  const latestAnswerId = thread?.last_answer_id ?? null;
  const reopenNeedsReview = reopenConflict || latestAnswerId !== reopenAnswerId;
  const replacementAnswer = reopenNeedsReview && thread?.can_reopen && answer &&
    answer.id === latestAnswerId && answer.id !== reopenAnswerId ? answer : undefined;
  const role = company?.role;
  const menu = {
    move: request.can_write && !archived && stages.length > 1,
    client: request.can_write && !archived && !request.client_id && !reviewingMail,
    due: Boolean(thread?.can_change_due),
    reopen: Boolean(thread?.can_reopen) && latestAnswerId !== null,
    archive: request.can_write && !archived,
    restore: archived && (role === 'admin' || (role === 'manager' && request.creator_user_id === user?.id)),
    delete: request.can_delete,
  };
  const hasMenu = Object.values(menu).some(Boolean);

  // «Создать и передать в снабжение» ведёт сюда с handoff=1: форма передачи открывается, как только видны права.
  useEffect(() => {
    if (!handoffRequested.current || !threadState?.thread) return;
    handoffRequested.current = false;
    if (threadState.thread.can_handoff) threadState.openHandoff();
  }, [threadState]);

  const download = useCallback(async (fileId: number, filename: string) => {
    setError('');
    try {
      await downloadApiFile(withCompanyContext(`/api/requests/${request.id}/files/${fileId}`, companyId), 'Не удалось скачать файл.', filename);
    } catch (issue) {
      setError(requestErrorMessage(issue));
    }
  }, [companyId, request.id]);

  function openSheet(next: Sheet) {
    setSheetError('');
    if (next === 'due') {
      const current = parseServerDate(thread?.supply?.due_at);
      setDue(current ? { preset: 'custom', value: localInputValue(current) } : noDue);
    } else if (next === 'reopen') {
      setReopenAnswerId(latestAnswerId);
      setReopenConflict(false);
    }
    setSheet(next);
  }
  function closeSheet() {
    if (busy) return;
    setSheet(null);
    setSheetError('');
  }
  async function run(task: () => Promise<unknown>, after: () => void) {
    if (busy) return;
    setBusy(true);
    setSheetError('');
    try {
      await task();
      setSheet(null);
      after();
    } catch (issue) {
      setSheetError(requestErrorMessage(issue));
      if (sheet === 'reopen' && issue instanceof ApiRequestError && issue.status === 409) {
        setReopenConflict(true);
        afterSupply();
      }
    } finally {
      setBusy(false);
    }
  }
  function afterSupply() {
    threadState?.refresh();
    reload();
  }
  function saveDue() {
    const late = dueError(due.value);
    if (late) {
      setSheetError(late);
      return;
    }
    void run(() => requestsApi(`/${request.id}/supply/due`, 'PATCH', { due_at: due.value ? new Date(due.value).toISOString() : null }), afterSupply);
  }
  function sendReopen() {
    if (reopenAnswerId === null || reopenNeedsReview) return;
    const body = reopenText.trim();
    if (!body) {
      setSheetError('Напишите, что уточнить в ответе.');
      return;
    }
    if (reopenAttempt.current?.answerId !== reopenAnswerId || reopenAttempt.current.body !== body) {
      reopenAttempt.current = { answerId: reopenAnswerId, body, key: operationKey('reopen-') };
    }
    const payload = { body, operation_key: reopenAttempt.current.key, expected_answer_id: reopenAnswerId };
    void run(() => requestsApi(`/${request.id}/supply/reopen`, 'POST', payload, undefined, companyId), () => {
      reopenAttempt.current = null;
      setReopenText('');
      afterSupply();
    });
  }
  async function createDeal() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await requestsApi(`/${request.id}/deal`, 'POST');
      reload();
    } catch (issue) {
      setError(requestErrorMessage(issue));
    } finally {
      setBusy(false);
    }
  }
  function chatHref(message?: string) {
    const params = new URLSearchParams(query);
    params.delete('companyId');
    params.delete('handoff');
    params.set('request', String(request.id));
    params.set('tab', 'chat');
    if (message) params.set('message', message);
    else params.delete('message');
    return withCompanyContext(`/requests?${params}`, companyId);
  }

  if (unavailable) return <div className={panel}>
    <p role="alert">Заявка недоступна.</p>
    <Link className={link} href={withCompanyContext(backPath, companyId)}>{backLabel}</Link>
  </div>;
  const stage = stages.find((stage) => stage.id === request.stage_id)?.name;
  const cardOnly = tab === 'card' ? 'grid' : 'hidden md:grid';
  const title = request.title || request.contact_name;
  const menuButton = hasMenu && <button type="button" className={iconButton} aria-label="Действия с заявкой" onClick={() => openSheet('menu')}>
    <MoreHorizontal className="size-5" aria-hidden />
  </button>;
  const chips = <div className="flex flex-wrap items-center gap-2">
    <span className={chip}>№{request.request_number ?? request.id}</span>
    {stage && <span className={chip}>{stage}</span>}
    {archived && <span className={chip}>В архиве</span>}
    <RequestStatusChip view={statusView} />
    <DueBadge view={dueBadge} />
  </div>;
  // К первому непрочитанному — только когда непрочитанные есть, иначе чат открывается внизу.
  const firstUnread = unreadCount > 0 ? listed?.first_unread_message_id : null;
  const grow = mobile ? 'flex-1 justify-center' : 'justify-center';
  const primaryButton = action && (action.kind === 'offer'
    ? <Link className={`${primary} ${grow}`} href={withCompanyNavigation(`/commercial-offers/new?request=${request.id}`, companyId)}>{action.label}</Link>
    : action.kind === 'reply' || action.kind === 'answer'
    ? <Link className={`${primary} ${grow}`} replace scroll={false}
      href={chatHref(action.kind === 'answer' ? 'answer' : firstUnread ? String(firstUnread) : undefined)}>{action.label}</Link>
    : <button className={`${primary} ${grow}`} type="button" disabled={busy}
      onClick={() => action.kind === 'handoff' ? threadState?.openHandoff() : action.kind === 'markSent' ? setMarkSentOpen(true) : void createDeal()}>{action.label}</button>);
  // Сделка: при ответе — внутри блока ответа, иначе внизу карточки. Ключ перемонтирует панель после создания.
  const deal = <Fragment key={hasDeal ? 'deal' : 'none'}>{renderDeal?.({ request, reload })}</Fragment>;

  return <RequestChatBridgeContext.Provider value={bridge}>
  <article className="crm-panel crm-desktop-panel grid min-w-0 content-start gap-3 md:p-4">
    {mobile === false && <header className="grid gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href={withCompanyContext(backPath, companyId)} className={`${link} text-sm`}>{backLabel}</Link>
          {/* `!`: общая типографика оболочки задаёт h2 размер вне слоя utilities. */}
          <h2 className="mt-1 text-[1.3125rem]! font-bold! leading-tight! [overflow-wrap:anywhere]">{title}</h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">{request.creator_name}</p>
        </div>
        {/* Десктоп: основная кнопка в шапке рядом с меню; на телефоне — липкая полоса внизу. */}
        <div className="flex shrink-0 items-center gap-2">
          {primaryButton && <fieldset aria-label="Основное действие" className="flex">{primaryButton}</fieldset>}
          {menuButton}
        </div>
      </div>
      {chips}
      <RequestStepper current={requestStep(status, hasDeal)} />
    </header>}
    <MobileRequestHeader companyId={companyId} route="/requests" requestId={request.id} requestNumber={request.request_number} title={title}
      client={request.client_name} phone={request.contact_phone} backPath={backPath} backLabel={backLabel}
      tab={tab} query={query} unread={unread} actions={mobile ? menuButton : undefined} />
    <div className={`grid min-w-0 items-start gap-4 ${reviewingMail ? '' : 'xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]'}`}>
    <section aria-label="Карточка заявки" className={`${cardOnly} min-w-0 gap-3`}>
      {mobile && <div className={`${mobileRequestPanel} grid gap-3 p-3`}>
        {chips}
        <RequestStepper current={requestStep(status, hasDeal)} />
      </div>}
      {answer && <SupplyAnswerCard message={answer} companyId={companyId} url={`/api/requests/${request.id}`} download={download}>
        {deal}
      </SupplyAnswerCard>}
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
      {mailDraft && <details key={mailDraft.id + mailDraft.status} open={reviewingMail} className="min-w-0">
        <summary className="mb-2 cursor-pointer text-sm font-semibold">Почтовый черновик и оригинал письма</summary>
        <DraftDetails id={mailDraft.id} companyId={companyId} refreshList={reload} embedded archived={archived} />
      </details>}
      {(!reviewingMail || lineCount) ? <RequestLinesPanel requestId={request.id} companyId={companyId}
        canEdit={request.can_write && !archived} viewerRole={role} refreshKey={request.updated_at} onChanged={reload} /> : null}
      {role !== 'supplier' && <RequestOffersPanel requestId={request.id} companyId={companyId} refreshKey={request.updated_at} onOfferSent={reload}
        onBindClient={menu.client ? () => openSheet('client') : undefined} />}
      {mobile === false && <div ref={setSummaryTarget} />}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {!answer && deal}
    </section>
    {mobile !== null && renderChat?.({
      request, reload: reloadList, mobileTab: mobile ? tab : undefined, messageId, summaryTarget: mobile ? null : summaryTarget, onAccessLost,
    })}
    </div>
    <section className={`${cardOnly} crm-panel p-3`}>
      <h3 className="font-semibold">История</h3>
      <ol className="mt-2 grid gap-2 text-sm">
        {events.map((event) => <li key={event.id} className="border-l-2 border-[var(--border-color)] pl-3">
          <p><strong>{labels[event.kind] ?? 'Изменение заявки'}</strong>
            {event.kind === 'due_changed'
              ? <span> · {event.body ? supplyDate(event.body) : 'без срока'}</span>
              : event.body && <span className="whitespace-pre-wrap [overflow-wrap:anywhere]"> · {event.body}</span>}</p>
          <p className="text-[var(--text-secondary)]">{event.actor_name} · <time dateTime={event.created_at}>{supplyDate(event.created_at)}</time></p>
        </li>)}
      </ol>
    </section>
    {/* «Создать сделку» на телефоне одна: она уже есть в карточке (в блоке ответа или внизу), полоса её не дублирует. */}
    {mobile && primaryButton && action?.kind !== 'deal' && tab !== 'chat' && <RequestActionBar mobile>{primaryButton}</RequestActionBar>}
    {latestOffer && <MarkSentSheet open={markSentOpen} onClose={() => setMarkSentOpen(false)} offerId={latestOffer.id}
      offerNumber={latestOffer.number} companyId={companyId} onDone={() => { reload(); reloadList(); }} />}
    <CrmSheet open={sheet !== null} onClose={closeSheet} title={sheet ? sheetTitles[sheet] : ''}>
      <div className="grid gap-3">
        {sheet === 'menu' && <div className="grid gap-2">
          {menu.move && <button className={menuItem} type="button" onClick={() => openSheet('move')}>Переместить</button>}
          {menu.client && <button className={menuItem} type="button" onClick={() => openSheet('client')}>Привязать клиента</button>}
          {menu.due && <button className={menuItem} type="button" onClick={() => openSheet('due')}>Изменить срок</button>}
          {menu.reopen && <button className={menuItem} type="button" onClick={() => openSheet('reopen')}>Запросить повторно</button>}
          {menu.archive && <button className={menuItem} type="button" onClick={() => openSheet('archive')}>В архив</button>}
          {menu.restore && <button className={menuItem} type="button" disabled={busy}
            onClick={() => void run(() => requestsApi(`/${request.id}/restore`, 'POST'), reload)}>Вернуть из архива</button>}
          {menu.delete && <button className={`${menuItem} text-red-700`} type="button" onClick={() => openSheet('delete')}>Удалить</button>}
        </div>}
        {sheet === 'move' && <div className="grid gap-2">
          <p className="text-sm text-[var(--text-secondary)]">Выберите этап — заявка перенесётся сразу.</p>
          {stages.map((target) => {
            const current = target.id === request.stage_id;
            return <button key={target.id} type="button" className={`${menuItem} justify-between`} aria-pressed={current} disabled={moving}
              onClick={() => current ? closeSheet() : void move(request, target).then((saved) => { if (saved) setSheet(null); })}>
              <span>{target.name}</span>{current && <span className="text-xs font-medium text-[var(--text-secondary)]">сейчас</span>}
            </button>;
          })}
          {moving && <output className="text-sm">Сохраняем этап…</output>}
          {moveError && <p className="text-sm text-red-600" role="alert">{moveError}</p>}
        </div>}
        {sheet === 'client' && <>
          <ClientPicker value={client} onChange={setClient} />
          <button className={primary} type="button" disabled={busy || !client}
            onClick={() => client && void run(() => requestsApi(`/${request.id}/client`, 'PATCH', { client_id: client.id }), reload)}>Привязать</button>
        </>}
        {sheet === 'due' && <>
          <DuePicker optional legend="Срок ответа" value={due} disabled={busy} onChange={(value) => { setSheetError(''); setDue(value); }} />
          <button className={primary} type="button" disabled={busy} onClick={saveDue}>Сохранить срок</button>
        </>}
        {sheet === 'reopen' && <>
          <p className="text-sm text-[var(--text-secondary)]">
            Заявка вернётся {thread?.supply?.assignee_name ? `исполнителю ${thread.supply.assignee_name}` : 'в снабжение'}, комментарий появится в переписке.
          </p>
          {replacementAnswer && <>
            <SupplyAnswerCard message={replacementAnswer} companyId={companyId} url={`/api/requests/${request.id}`} download={download} />
            <button type="button" className={button} disabled={busy} onClick={() => {
              setReopenAnswerId(replacementAnswer.id);
              setReopenConflict(false);
              setSheetError('');
            }}>Уточнить новый ответ</button>
          </>}
          <label className="grid gap-1 text-sm font-medium">Что уточнить
            <textarea className={field} rows={4} maxLength={4000} value={reopenText} disabled={busy}
              onChange={(event) => setReopenText(event.target.value)} />
          </label>
          <button className={primary} type="button" disabled={busy || reopenNeedsReview} onClick={sendReopen}>Запросить повторно</button>
        </>}
        {sheet === 'archive' && <form className="grid gap-3" onSubmit={(event) => {
          event.preventDefault();
          const reason = new FormData(event.currentTarget).get('reason');
          void run(() => requestsApi(`/${request.id}/archive`, 'POST', { reason }), reload);
        }}>
          <label className="grid gap-1 text-sm font-medium">Причина архивации
            <textarea className={field} name="reason" required maxLength={2000} disabled={busy} />
          </label>
          <button className={primary} type="submit" disabled={busy}>В архив</button>
        </form>}
        {sheet === 'delete' && <>
          <p className="text-sm">Удалить заявку №{request.request_number ?? request.id} вместе с историей и перепиской? Это действие нельзя отменить.</p>
          <button className={danger} type="button" disabled={busy}
            onClick={() => void run(() => requestsApi(`/${request.id}?confirm=true`, 'DELETE'), onDeleted)}>Удалить заявку</button>
        </>}
        {sheet && sheet !== 'menu' && <button className={button} type="button" disabled={busy} onClick={() => openSheet('menu')}>Назад к действиям</button>}
        {sheetError && <p role="alert" className="text-sm text-red-600">{sheetError}</p>}
      </div>
    </CrmSheet>
  </article>
  </RequestChatBridgeContext.Provider>;
}
