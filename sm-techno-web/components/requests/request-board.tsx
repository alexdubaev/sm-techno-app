'use client';

// Оркестратор маршрута /requests: разбор request, client, new, from, фильтров в URL;
// данные (список, этапы, карточка — раздельные ревизии), перенос по этапам, раскладка экрана.
import Link from 'next/link';
import { type DragEvent, type ReactNode, useCallback, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/components/auth-provider';
import { CrmFab } from '@/components/crm/crm-fab';
import { readObservedRequest } from '@/components/supply/supply-api';
import { ApiRequestError } from '@/lib/api';
import { getActiveCompanyId, withCompanyContext } from '@/lib/company-context';
import { mobileRequestTab, requestMessageId, useMobileRequestViewport, type MobileRequestTab, type RequestMessageId } from './mobile-request-header';
import { requestErrorMessage, requestsApi, requestUi } from './request-api';
import { CreateRequestForm } from './request-create-sheet';
import { RequestDetail } from './request-detail';
import { KanbanRequestCard, RequestKanban } from './request-kanban';
import { isOverdue, RequestList, RequestListItem, RequestsEmpty, StageTabs } from './request-list';
import { sortByUrgency, type SupplyKey } from './request-status';
import { RequestsToolbar, StageSettings } from './requests-toolbar';
import { matchesPreset, requestListQuery, useRequestFilters, type RequestPreset } from './use-request-filters';
import { isAccessLoss, useRequestData } from './use-request-data';
import type { OfferStage } from '@/lib/types';
import type { OfferCreateBlocker } from './request-lines-api';

export type Stage = { id: number; name: string };
export type Client = { id: number; name: string; phone: string | null; contact_person: string | null };
export type BoardEvent = { id: number; kind: string; body: string; actor_name: string; created_at: string };
/** Запись заявки из GET /api/requests и GET /api/requests/{id}. Единое место типа для экранов заявок. */
export type RequestRecord = {
  id: number;
  request_number?: string | null;
  mail_draft?: { id: string; status: 'review' | 'transferring' | 'sent' | 'rejected' };
  creator_user_id: number;
  creator_name: string;
  stage_id: number;
  client_id: number | null;
  client_name: string | null;
  contact_name: string;
  contact_phone: string;
  title: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  archive_reason: string | null;
  can_write: boolean;
  can_delete: boolean;
  /** null — заявка не передана в снабжение (в списке ключ есть всегда). */
  supply_status?: Exclude<SupplyKey, 'none'> | null;
  assignee_name?: string | null;
  answered_at?: string | null;
  /** Создатель ещё не прочитал последний ответ снабжения. */
  answer_unread?: boolean;
  /** max(updated_at, последнее сообщение), наивная UTC-строка. */
  activity_at?: string;
  due_at?: string | null;
  first_unread_message_id?: number | null;
  unread_count?: number;
  last_message_id?: number | null;
  personal_message_count?: number;
  /** Позиции и КП заявки. Нет у старых ответов; у снабженца offer_count = 0, latest_offer = null. */
  line_count?: number;
  lines_need_supply?: number;
  offer_count?: number;
  latest_offer?: { id: number; number: string; status: string; sent_at: string | null; stage?: OfferStage } | null;
  /** Только в карточке заявки (не в списке и не у снабженца): почему «Создать КП» не пройдёт. */
  offer_create_blocker?: OfferCreateBlocker | null;
};
export type Listing = { requests: RequestRecord[]; can_create: boolean; can_manage_stages: boolean };
export type Detail = { request: RequestRecord; events: BoardEvent[] };
export type RequestSlotProps = {
  request: RequestRecord;
  reload: () => void;
  mobileTab?: MobileRequestTab;
  messageId?: RequestMessageId;
  summaryTarget?: HTMLElement | null;
  onAccessLost?: () => void;
};
export type BoardProps = {
  headerSettings?: ReactNode;
  draftsAction?: ReactNode;
  renderChat?: (props: RequestSlotProps) => ReactNode;
  renderDeal?: (props: RequestSlotProps) => ReactNode;
};

const { primary, panel, link } = requestUi;
// Параметры фильтров, которые переносятся в ссылки на заявки и в «Назад».
const filterKeys = ['mine', 'preset', 'q', 'stage', 'layout'];
const listPresets: RequestPreset[] = ['active', 'answers', 'waiting', 'not_sent', 'overdue'];

function matchesText(item: RequestRecord, term: string) {
  return [item.title, item.contact_name, item.contact_phone, item.client_name, item.request_number]
    .some((value) => value?.toLocaleLowerCase('ru').includes(term.replace(/^№\s*/, '')));
}

export function RequestBoard(props: BoardProps) {
  const { companyId } = useAuth();
  return companyId ? <CompanyBoard key={companyId} companyId={companyId} {...props} /> : null;
}

function CompanyBoard({ companyId, headerSettings, draftsAction, ...slots }: BoardProps & { companyId: string }) {
  const { company, user } = useAuth();
  const role = company?.role ?? 'observer';
  const mobile = useMobileRequestViewport();
  const params = useSearchParams();
  const router = useRouter();
  const requestId = params.get('request');
  const clientId = params.get('client');
  const createFromLink = params.get('new') === '1';
  const fromCrm = params.get('from') === 'crm';
  const fromClient = params.get('from') === 'client' && clientId !== null && /^[1-9]\d*$/.test(clientId);
  const { filters, setFilters, activeCount, reset } = useRequestFilters(companyId, role, user?.id);
  const [listRevision, setListRevision] = useState(0);
  const [detailRevision, setDetailRevision] = useState(0);
  const [stagesRevision, setStagesRevision] = useState(0);
  // Отметка прочтения и переписка обновляют только список; действия с заявкой — всё.
  const reloadList = useCallback(() => setListRevision((value) => value + 1), []);
  const reloadAll = useCallback(() => {
    setListRevision((value) => value + 1);
    setDetailRevision((value) => value + 1);
    setStagesRevision((value) => value + 1);
  }, []);
  const [create, setCreate] = useState(false);
  const showCreate = create || createFromLink;
  const [dragged, setDragged] = useState<RequestRecord>();
  const [dropStage, setDropStage] = useState<number>();
  const movePending = useRef(false);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState('');
  const [moveStatus, setMoveStatus] = useState('');
  const listQuery = requestListQuery(filters);
  const listing = useRequestData<Listing>(`/api/requests${listQuery ? `?${listQuery}` : ''}`, listRevision, { poll: true, keepPrevious: true });
  const stages = useRequestData<{ stages: Stage[] }>('/api/requests/stages', stagesRevision);
  const detail = useRequestData<Detail>(requestId === null ? null : `/api/requests/${encodeURIComponent(requestId)}`, detailRevision, { poll: true });
  const client = useRequestData<{ clients: Client[] }>(
    clientId && listing?.data?.can_create ? `/api/requests/clients?client_id=${encodeURIComponent(clientId)}` : null, 0,
  );
  const now = new Date();
  const loaded = (listing?.data?.requests ?? []).map((item) => {
    if (company?.role !== 'observer' || !user?.id || item.personal_message_count === undefined) return item;
    const viewed = readObservedRequest(companyId, user.id, item.id);
    return { ...item, unread_count: Math.max(0, item.personal_message_count - viewed) };
  });
  // Пока сервер ищет по новому запросу, прежний список сразу сужается по тем же полям.
  const term = filters.q.trim().toLocaleLowerCase('ru');
  const items = listing?.stale && term ? loaded.filter((item) => matchesText(item, term)) : loaded;
  const archived = filters.preset === 'archived';
  const presetItems = archived ? items : items.filter((item) => matchesPreset(item, filters.preset, now));
  const visible = sortByUrgency(filters.stage === null ? presetItems : presetItems.filter((item) => item.stage_id === filters.stage), now);
  const columns = stages?.data?.stages ?? [];
  const stageName = (id: number) => columns.find((stage) => stage.id === id)?.name;
  const byStage = new Map<number, RequestRecord[]>();
  for (const item of sortByUrgency(presetItems, now)) {
    const cards = byStage.get(item.stage_id);
    if (cards) cards.push(item);
    else byStage.set(item.stage_id, [item]);
  }
  const stageCounts = new Map([...byStage].map(([id, cards]) => [id, cards.length]));
  const stageOverdue = new Map([...byStage].map(([id, cards]) => [id, cards.filter((item) => isOverdue(item, now)).length]));
  const stageScoped = filters.stage === null ? items : items.filter((item) => item.stage_id === filters.stage);
  const presetCounts = archived || !listing?.data ? undefined
    : Object.fromEntries(listPresets.map((preset) => [preset, stageScoped.filter((item) => matchesPreset(item, preset, now)).length]));
  const layout = archived ? 'list' : filters.layout;
  const listLoading = !listing?.data && !listing?.error;

  const filterQuery = (() => {
    const kept = new URLSearchParams();
    for (const key of filterKeys) {
      const value = params.get(key);
      if (value !== null) kept.set(key, value);
    }
    return kept.toString();
  })();
  const boardPath = filterQuery ? `/requests?${filterQuery}` : '/requests';
  const requestHref = (id: number) => withCompanyContext(`/requests?request=${id}${filterQuery ? `&${filterQuery}` : ''}`, companyId);
  // Оба варианта карточки открывают раздел, в котором видны заявки этого клиента.
  const clientParam = company?.isLegacy === true ? 'documents' : 'client';
  const clientPath = fromClient ? `/crm?${clientParam}=${clientId}&section=requests` : null;
  const backPath = clientPath ?? (fromCrm ? '/crm' : boardPath);
  const backLabel = clientPath ? 'К карточке клиента' : fromCrm ? 'К ближайшим событиям' : 'К доске заявок';
  const tab = mobileRequestTab(params.get('tab'));
  const canCreate = Boolean(listing?.data?.can_create);
  const offerCreate = canCreate && !showCreate && !clientId;

  function canMove(item: RequestRecord) {
    return item.can_write && !item.archived_at && (company?.role === 'admin' || company?.role === 'manager');
  }
  async function move(item: RequestRecord, target: Stage) {
    if (movePending.current || getActiveCompanyId() !== companyId || !canMove(item)) return false;
    if (item.stage_id === target.id) return true;
    movePending.current = true;
    setMoving(true);
    setMoveError('');
    setMoveStatus('');
    try {
      await requestsApi(`/${item.id}/stage`, 'PATCH', {
        stage_id: target.id, expected_stage_id: item.stage_id,
      }, undefined, companyId);
      if (getActiveCompanyId() !== companyId) return false;
      reloadAll();
      setMoveStatus(`Заявка №${item.request_number ?? item.id} перемещена в этап «${target.name}».`);
      return true;
    } catch (error) {
      if (getActiveCompanyId() === companyId) {
        reloadAll();
        setMoveError(error instanceof ApiRequestError && error.status === 409
          ? 'Заявка изменилась. Проверьте текущий этап перед переносом.'
          : requestErrorMessage(error));
      }
      return false;
    } finally {
      movePending.current = false;
      setMoving(false);
    }
  }
  function endDrag() {
    setDragged(undefined);
    setDropStage(undefined);
  }
  function dragStart(item: RequestRecord) {
    if (moving || !canMove(item)) return undefined;
    return (event: DragEvent<HTMLAnchorElement>) => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-crm-request', String(item.id));
      setDragged(item);
    };
  }
  function canDrop(target: Stage) {
    return dragged && !moving && canMove(dragged) && dragged.stage_id !== target.id;
  }
  function overStage(event: DragEvent<HTMLElement>, target: Stage) {
    if (!canDrop(target)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropStage(target.id);
  }
  function leaveStage(event: DragEvent<HTMLElement>, target: Stage) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setDropStage((current) => current === target.id ? undefined : current);
  }
  function dropOnStage(event: DragEvent<HTMLElement>, target: Stage) {
    if (!dragged || !canDrop(target)) return;
    event.preventDefault();
    endDrag();
    const current = items.find((item) => item.id === dragged.id);
    if (event.dataTransfer.getData('application/x-crm-request') === String(dragged.id) && current?.stage_id === dragged.stage_id) {
      void move(current, target);
    }
  }
  function startCreate() {
    setCreate(true);
    if (requestId !== null) router.replace(withCompanyContext(boardPath, companyId), { scroll: false });
  }

  // Карточку убираем при потере доступа (401/403/404) или если данных ещё нет. Временный сбой опроса
  // (сеть, тайм-аут, 5xx) оставляет карточку: иначе пропадает несохранённый ввод в её шторках.
  const detailLost = Boolean(detail?.error) && (!detail?.data || isAccessLoss(detail?.errorStatus));
  const selectedDetail = requestId === null
    ? null
    : detailLost ? <div className={panel}><p role="alert">{detail?.error}</p><Link className={link} href={withCompanyContext(backPath, companyId)}>{backLabel}</Link></div>
      : detail?.data ? <>
        {detail.error && <output className="block text-sm text-red-600">Не удалось обновить заявку. Показаны последние данные.</output>}
        <RequestDetail key={requestId} detail={detail.data} stages={columns} companyId={companyId}
          reload={reloadAll} reloadList={reloadList} onDeleted={() => { reloadAll(); router.replace(withCompanyContext(backPath, companyId)); }}
          backPath={backPath} backLabel={backLabel} query={params.toString()} tab={tab} messageId={requestMessageId(params.get('message'))}
          listed={items.find((item) => item.id === detail.data?.request.id)}
          unread={items.find((item) => item.id === detail.data?.request.id)?.unread_count} move={move} moving={moving} moveError={moveError} {...slots} />
      </>
      : <output>Загрузка заявки…</output>;

  const emptyAction = 'min-h-11 font-semibold text-[var(--text-primary)] underline underline-offset-2';
  const empty = !listing?.data || visible.length ? null
    : term ? <RequestsEmpty title={`По запросу «${filters.q.trim()}» ничего не найдено`}
      action={<button type="button" className={emptyAction} onClick={() => setFilters({ q: '' })}>Сбросить поиск</button>} />
      : activeCount ? <RequestsEmpty title="В этой подборке нет заявок"
        action={<button type="button" className={emptyAction} onClick={reset}>Сбросить фильтры</button>} />
        : filters.mine && role !== 'observer' ? <RequestsEmpty title={archived ? 'В архиве нет ваших заявок' : 'У вас нет активных заявок'}
          action={<button type="button" className={emptyAction} onClick={() => setFilters({ mine: false })}>Показать все заявки</button>} />
          : <RequestsEmpty title={archived ? 'Архив пуст' : 'Заявок пока нет'} />;
  const listItems = (list: RequestRecord[], draggable = false) => list.map((item) => <RequestListItem key={item.id} request={item}
    href={requestHref(item.id)} now={now} selected={String(item.id) === requestId} stage={stageName(item.stage_id)}
    onDragStart={draggable ? dragStart(item) : undefined} onDragEnd={draggable ? endDrag : undefined} />);
  const phoneStage = filters.stage ?? columns[0]?.id;
  const phoneBoardItems = phoneStage === undefined ? [] : byStage.get(phoneStage) ?? [];

  const startScreen = requestId === null && mobile !== null && <>
    {mobile && layout === 'board' && columns.length > 0 && <>
      <StageTabs stages={columns} selected={phoneStage} counts={stageCounts} overdue={stageOverdue}
        onSelect={(stage) => setFilters({ stage: stage.id })} />
      {phoneBoardItems.length > 0
        ? <RequestList label={`Заявки этапа «${stageName(phoneStage!) ?? ''}»`}>{listItems(phoneBoardItems)}</RequestList>
        : listing?.data && (empty ?? <RequestsEmpty title="На этом этапе нет заявок" />)}
    </>}
    {layout === 'list' && <>
      {visible.length > 0 && <RequestList label="Заявки по срочности" columns={!mobile}>{listItems(visible)}</RequestList>}
      {empty}
    </>}
    {!mobile && layout === 'board' && <>
      {(term || activeCount > 0) && empty}
      <RequestKanban loading={listLoading || (!stages?.data && !stages?.error)} stale={listing?.stale}
        columns={columns.filter((stage) => filters.stage === null || stage.id === filters.stage).map((stage) => {
          const cards = byStage.get(stage.id) ?? [];
          return {
            ...stage,
            dropState: canDrop(stage) ? dropStage === stage.id ? 'active' : 'ready' : undefined,
            dropHandlers: {
              onDragOver: (event) => overStage(event, stage),
              onDragLeave: (event) => leaveStage(event, stage),
              onDrop: (event) => dropOnStage(event, stage),
            },
            count: cards.length,
            overdue: stageOverdue.get(stage.id) ?? 0,
            cards: cards.map((item) => <KanbanRequestCard key={item.id} request={item} now={now}
              href={requestHref(item.id)} onDragStart={dragStart(item)} onDragEnd={endDrag} />),
          };
        })} />
    </>}
    {listLoading && <output className="text-sm">Загрузка заявок…</output>}
  </>;

  return <>
  <section aria-labelledby={requestId === null || mobile === false ? 'requests-heading' : undefined} data-mobile-request-detail={requestId !== null ? '' : undefined}
    className={`grid w-full min-w-0 content-start gap-3 ${mobile && requestId === null && offerCreate ? 'crm-fab-scroll-region' : 'pb-4'} md:gap-4`}>
    {mobile !== null && (requestId === null || !mobile) && <RequestsToolbar mobile={mobile} filters={filters} setFilters={setFilters}
      activeCount={activeCount} reset={reset} showMine={role === 'manager' || role === 'admin'} presetCounts={presetCounts}
      stages={columns} stageCounts={stageCounts} visibleCount={visible.length} stale={Boolean(listing?.stale)} onRefresh={reloadAll}
      stageSettings={listing?.data?.can_manage_stages ? <StageSettings stages={columns} reload={reloadAll} /> : null}
      headerSettings={headerSettings}
      draftsAction={requestId === null ? draftsAction : null}
      create={!mobile && offerCreate ? <button className={primary} type="button" onClick={startCreate}>Новая заявка</button> : null} />}
    {(listing?.error || stages?.error) && <p role="alert" className="text-red-600">{listing?.error || stages?.error}</p>}
    {moveError && <p className="text-sm text-red-600" role="alert">{moveError}</p>}
    {(moving || moveStatus) && <output className="text-sm">{moving ? 'Сохраняем этап…' : moveStatus}</output>}
    {requestId === null && <>
      {client?.error && <p role="alert" className="text-red-600">{client.error}</p>}
      {/* С клиентом форма ждёт его данных, иначе подстановка клиента теряется (?client=ID&new=1). */}
      {canCreate && (clientId ? Boolean(client?.data || client?.error) : showCreate) &&
        <CreateRequestForm key={clientId ?? 'new'} prefilled={client?.data?.clients[0] ?? null}
          onCreated={(record, { handoff }) => {
            reloadAll();
            setCreate(false);
            // «Создать и передать» открывает заявку с формой передачи (handoff=1 читает карточка), возврат сохраняется.
            const origin = fromClient ? `&from=client&client=${clientId}` : fromCrm ? '&from=crm' : '';
            const filters = filterQuery ? `&${filterQuery}` : '';
            router.replace(withCompanyContext(handoff || !clientPath
              ? `/requests?request=${record.id}${handoff ? '&handoff=1' : ''}${filters}${origin}` : clientPath, companyId));
          }}
          onClose={() => {
            setCreate(false);
            if (clientId || createFromLink) router.replace(withCompanyContext(backPath, companyId));
          }} />}
    </>}
    {startScreen}
    {requestId !== null && !archived && columns.length > 0 && <section aria-label="Этапы заявок" className="hidden flex-wrap gap-2 md:flex">
      {columns.map((target) => {
        // Таск 03: клик по этапу переносит открытую заявку; перетаскивание из списка работает как раньше.
        const open = detail?.data?.request;
        const current = open?.stage_id === target.id;
        const movable = open !== undefined && !current && !moving && canMove(open);
        return <button key={target.id} type="button" aria-pressed={current} aria-disabled={!movable || undefined}
          title={movable ? `Перенести заявку в «${target.name}»` : undefined}
          className={`crm-control min-h-11 px-3 py-2 text-sm font-medium aria-pressed:border-transparent! aria-pressed:[background:var(--crm-nav-background)]! aria-pressed:text-white ${movable ? '' : 'cursor-default'} ${dropStage === target.id ? 'crm-drop-active' : canDrop(target) ? 'crm-drop-ready' : ''}`}
          onClick={() => { if (open && movable) void move(open, target); }}
          onDragOver={(event) => overStage(event, target)}
          onDragLeave={(event) => leaveStage(event, target)}
          onDrop={(event) => dropOnStage(event, target)}>
          <span>{target.name}</span> <span className="ml-1 opacity-75">{stageCounts.get(target.id) ?? 0}</span>
        </button>;
      })}
    </section>}
    {requestId !== null && <div className="grid min-w-0 items-start gap-4 md:grid-cols-[minmax(17rem,0.8fr)_minmax(0,2fr)]">
      <aside aria-label="Список заявок" className="hidden min-w-0 gap-2 md:sticky md:top-4 md:grid">
        {visible.length > 0 && <ul className="grid gap-2 md:max-h-[calc(100dvh-12rem)] md:overflow-y-auto md:p-1">{listItems(visible, !mobile)}</ul>}
        {empty}
        {listLoading && <output className="text-sm">Загрузка заявок…</output>}
      </aside>
      {selectedDetail}
    </div>}
    {requestId === null && !canCreate && listing?.data && clientId && <p className="text-sm text-[var(--text-secondary)]">Создавать заявки может только менеджер или администратор.</p>}
  </section>
  {mobile && requestId === null && offerCreate && <CrmFab label="Новая заявка" onClick={startCreate} />}
  </>;
}

export default RequestBoard;
