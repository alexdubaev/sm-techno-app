# Границы и правила проекта

Каждый исполнитель и ревьюер читает этот файл первым.

## Правила проекта (из AGENTS.md и прошлых сборок — не пересматривать)

- Работа только в worktree `D:\codex\sm-techno-crm-orders`, ветка `codex/crm-orders-ux`. Не трогать основной checkout `D:\codex\sm-techno-app`, рабочую БД `stock_sync.db`, `storage/`, настройки 1С. Тесты — на временных БД/storage и синтетическом Fernet-ключе. Деплой не выполнять.
- Не ломать логику остатков, резервов, счетов, заказов 1С, складов и импорта Excel.
- Для отображения клиента/товара использовать наименование для документов (`document_name` / `full_name`), не `name`/`Description`, кроме аварийной совместимости со старыми пустыми данными.
- Пользователь разрешил менять API, схему и всё нужное (бриф, «Дополнения»: «Q3 можно трогать и изменять все что потребуется»). Любое изменение схемы — аддитивная миграция в существующем механизме, данные не теряются; изменение контракта — фронт и бэк в одном таске, тесты обновлены.
- Договорились (дословно из PROGRESS.md):
  - В «Стекле» у кнопок, вкладок и списков общий радиус 12 px. Для экранных таблиц используется один компонент, а содержимое и столбцы задаёт экран. На узком экране широкая таблица прокручивается внутри своего блока. Любые изменения радиуса и оформления вносить централизованно.
  - Темы переключаются на устройстве. Стекло по умолчанию. В новом оформлении используются существующие данные, маршруты и права.
  - Глобальная AppShell/sidebar/navigation сохраняется.
  - Удалённые заголовок «Обзор компании» и подпись о DeepSeek не возвращать. Никаких новых placeholders/dependencies.
  - AGENTS.md принадлежит владельцу и не меняется.
  - У СМ ТЕХНО и SIRNICE одинаковый интерфейс и разные данные. Доски, внутренняя переписка, файлы и непрочитанные работают без Telegram. Сделка и передача в снабжение выполняются отдельными действиями. Для создания заявки достаточно доступного клиента или имени контакта. Передача в снабжение допускает пустой комментарий и отсутствие вложений. Этапы доски настраиваемые.
- Новые npm-зависимости не добавлять (используем lucide-react и то, что уже есть).
- Обе темы («Стекло» и «Классическая») должны оставаться рабочими; основная — «Стекло».

## Границы, решённые в спецификации

Имена — английские, как в существующем коде. Роль менеджера в backend — `user`.

### B1. Backend: доска заявок (`stock_sync_web/request_board.py`) и снабжение (`request_supply.py`)
Владеет: правилами прав, статусом снабжения, непрочитанными, событиями истории. Скрывает SQL.
- `GET /api/requests` — прежние параметры + `client_id: int | None`. Каждый `RequestRecord` дополнительно: `supply_status: 'pending'|'claimed'|'answered'|None` (None = не передана, ключ присутствует всегда), `assignee_name: str|None`, `answered_at: str|None`, `answer_unread: bool`, `activity_at: str` (ISO, max(updated_at, последнее сообщение)), `unread_count: int` (всегда присутствует, 0 по умолчанию).
- `GET /api/supply` — `SupplyCard` дополнительно: `assignee_user_id: int|None`, `contact_phone: str`, `stage_name: str`, `activity_at: str`.
- Правило непрочитанных: сообщения `kind='handoff'` не считаются; менеджер, не являющийся создателем или исполнителем, получает `unread_count=0`, `answer_unread=false`; admin — как раньше; observer — как раньше (`personal_message_count`).
- `answer_unread` = создатель ещё не отметил прочтение сообщения `answer` с наибольшим id. Для не-создателя всегда `false`.
- Новые эндпоинты (JSON, `X-Company-Id`, ответ — обновлённая сводка `{supply: SupplyState}` или `{request: RequestRecord}`):
  - `POST /api/supply/{id}/release` — исполнитель или admin, до ответа; 409 если ответ уже есть; событие `released`.
  - `POST /api/requests/{id}/supply/reopen` `{body: str (1..4000), operation_key: str}` — создатель или admin, только при `answered`; очищает `answered_at`, оставляет исполнителя, пишет `request_messages(kind='message')`, событие `reopened`; идемпотентно по `operation_key`.
  - `PATCH /api/requests/{id}/supply/due` `{due_at: str|None}` — создатель или admin, до ответа; прошлое → 422 «Срок ответа уже прошёл»; событие `due_changed`.
  - `POST /api/requests/{id}/restore` — создатель или admin, только архивная; событие `restored`.
  - `POST /api/requests/{id}/handoff` — прежний контракт + 422 для `due_at` в прошлом.
- Thread-опции (`_options`) дополнительно: `can_release`, `can_reopen`, `can_change_due`.
- Все заявочные действия отказывают в архиве (как сейчас), кроме `restore`.

### B2. Backend: уведомления (`request_notifications.py`)
Новые виды в `NOTICE`: `supply_claimed` → создатель заявки; `manager_message` → исполнитель (только если исполнитель есть и привязан Telegram). Прежние виды и получатели без изменений. Telegram остаётся необязательным.

### F1. Frontend: словарь и срочность — `sm-techno-web/components/requests/request-status.ts` (+ `request-status-chip.tsx`)
Единственный источник подписей статусов, SLA и порядка. Чистые функции, тестируются vitest.
```ts
export type SupplyKey = 'none' | 'pending' | 'claimed' | 'answered';
export type StatusView = { key: SupplyKey | 'answer_ready' | 'answer_seen'; label: string; tone: 'neutral'|'waiting'|'progress'|'ready'|'muted' };
export function managerStatus(r: { supply_status?: SupplyKey|null; assignee_name?: string|null; answer_unread?: boolean }): StatusView;
export function supplyStatus(c: { supply_status: Exclude<SupplyKey,'none'>; assignee_name?: string|null; assignee_user_id?: number|null }, currentUserId?: number): StatusView;
export type DueView = { tone: 'overdue'|'soon'|'normal'; label: string; title: string } | null;
export function dueView(due_at: string|null|undefined, answered: boolean, now?: Date): DueView;  // «Просрочено на 5 ч», «Осталось 3 ч», «до 05.12, 12:00»
export function urgencyRank(r: RequestLike, now?: Date): number;         // 0 = самое срочное
export function sortByUrgency<T extends RequestLike>(items: T[], now?: Date): T[];
export function sortSupplyQueue<T extends SupplyLike>(items: T[], now?: Date): T[];
```
`<RequestStatusChip view={StatusView} />` и `<DueBadge view={DueView} />` — единственные визуальные чипы статуса/срока (классы `crm-badge`, `crm-badge--ready|--due|--overdue|--progress`).

### F2. Frontend: примитивы стекла — `sm-techno-web/components/crm/crm-sheet.tsx`, `crm-fab.tsx`
```tsx
export function CrmSheet(props: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; size?: 'auto'|'full' }): JSX.Element; // снизу на <48rem, справа панелью на ≥48rem; Esc/фон закрывают; фокус-ловушка; на Radix Dialog из существующих ui
export function CrmFab(props: { href?: string; onClick?: () => void; label: string; icon?: ReactNode }): JSX.Element; // только <48rem, над нижним доком
```
Стили — в `app/crm-surfaces.css` (`.crm-sheet`, `.crm-fab`, токены `--crm-overdue`, `--crm-today`, `--crm-progress`), с вариантом для классической темы.

### F3. Frontend: состояние фильтров заявок — `sm-techno-web/components/requests/use-request-filters.ts`
```ts
export type RequestPreset = 'active' | 'answers' | 'waiting' | 'not_sent' | 'overdue' | 'archived';
export type RequestFilters = { mine: boolean; preset: RequestPreset; q: string; stage: number | null; layout: 'list' | 'board' };
export function useRequestFilters(companyId: string, role: CompanyRole, userId: number | undefined): {
  filters: RequestFilters; setFilters: (patch: Partial<RequestFilters>) => void; activeCount: number; reset: () => void;
};
```
URL-параметры: `mine=1|0`, `preset`, `q`, `stage`, `layout`. Прочие параметры (`request`, `tab`, `message`, `client`, `new`, `from`) сохраняются нетронутыми. Значение `mine` без параметра — localStorage `crm-requests-mine:{companyId}:{userId}`, иначе по роли (manager → true). `layout` по умолчанию: телефон `list`, десктоп `board`. Серверу уходят `archived` (preset=archived), `mine`, `q`; остальные пресеты фильтруются на клиенте.

### F4. Frontend: загрузка данных — `sm-techno-web/components/requests/use-request-data.ts`
```ts
export function useRequestData<T>(path: string | null, revision: number, options?: { poll?: boolean; keepPrevious?: boolean }):
  { data?: T; error?: string; loading: boolean; stale: boolean } | undefined;
```
Ревизии раздельные: `listRevision`, `detailRevision`, `stagesRevision`. Отметка прочтения повышает только `listRevision`.

### F5. Frontend: экраны (каждый — свой файл, общий код через F1–F4)
- `components/requests/` — `requests-toolbar.tsx` (шапка списка: телефон и десктоп), `request-list.tsx` (список по срочности, карточка заявки — один компонент `RequestListItem` для списка и мастер-колонки), `request-kanban.tsx` (доска), `request-create-sheet.tsx` (создание), `request-detail.tsx` (карточка, степпер, основное действие, меню), `request-board.tsx` остаётся оркестратором маршрута `/requests` (разбор `request`, `client`, `new`, `from`, `stage`).
- `components/supply/` — `supply-queue.tsx` (вкладки, поиск, «Взять»), `supply-workspace.tsx` (оркестратор `/supply`, мастер-деталь), `request-chat.tsx` (переписка; черновики — в состоянии родителя/`sessionStorage` по `requestId`+режиму, не теряются при смене вкладки).
- Карточка клиента: `components/crm/client-requests-panel.tsx` (блок «Заявки» + `NewClientRequestLink`), подключается в `crm-workspace.tsx` и `crm/mobile/mobile-client-detail.tsx`.
- `NewClientRequestLink` → `/requests?client={id}&new=1&from=client`. Возврат при `from=client` — в карточку клиента того же `client`.

### Швы для тестов
- pytest через фикстуру `auth_api` (`tests/auth/conftest.py`): новые поля и эндпоинты B1, правила непрочитанных, уведомления B2.
- vitest: F1 (чистые функции), F3 (URL/localStorage), экранные integration-тесты с моками `/api/requests` и `/api/supply` (как `tests/settings/request-access-loss.test.tsx`).
- Playwright `npm run test:auth:e2e` (сид `tests/support/run_auth_backend.py`, ширины 390/1280/1600): сценарии с изменёнными подписями обновляются в тасках, которые их меняют.

## Команды и окружение

- Корень: `D:\codex\sm-techno-crm-orders` (worktree, ветка `codex/crm-orders-ux`). Python: в worktree нет `.venv` — использовать `D:\codex\sm-techno-app\.venv\Scripts\python.exe` (далее `PY`). Frontend: `sm-techno-web`, зависимости установлены (`npm ci` выполнен).
- Backend-тесты: `PY -m pytest tests/auth -q --strict-markers` (затем при широких изменениях `PY -m pytest tests -q --strict-markers`). Один файл: `PY -m pytest tests/auth/test_request_supply.py -q`.
- Frontend, единая проверка (из `sm-techno-web`): `npm run test:auth && npm run test:settings && npm run lint && npx tsc --noEmit --incremental false`. Один файл: `npx vitest run --config vitest.auth.config.ts tests/crm/<file>`.
- E2E: `$env:SM_TECHNO_TEST_PYTHON="D:\codex\sm-techno-app\.venv\Scripts\python.exe"; npm run test:auth:e2e -- tests/e2e/<spec>.ts` (только через npm script; порты 18000/13000 должны быть свободны). Сборка: `npm run build`.
- `next dev`/`build` переписывает `sm-techno-web/AGENTS.md` и `sm-techno-web/next-env.d.ts` — перед коммитом вернуть: `git checkout -- sm-techno-web/AGENTS.md sm-techno-web/next-env.d.ts`. Эти файлы не коммитить.
- Ручной стенд с синтетическими заявками: `ux-audit.md` §1 и приложение A (скрипт поднимает backend на 18000 и засевает 13 заявок).
- Коммиты: только свои пути; трейлер `--trailer "Requirements: R0x"`; без co-author.

## Что построили таски

### T01 (фундамент)
- `GET /api/requests`: параметр `client_id`; в каждой записи всегда `supply_status|null`, `assignee_name`, `answered_at`, `answer_unread`, `unread_count`, `activity_at` (наивная UTC-строка, как `updated_at`; парсить `parseServerDate`).
- `GET /api/supply`: + `assignee_user_id`, `contact_phone`, `stage_name`, `activity_at`.
- `POST /api/supply/{id}/release` → `{supply}`; `POST /api/requests/{id}/supply/reopen {body, operation_key}` → `{supply}`; `PATCH /api/requests/{id}/supply/due {due_at|null}` → `{supply}`; `POST /api/requests/{id}/restore` → `{request}`. `{supply}` = SupplyState (`sent_at, due_at, assignee_name, claimed_at, answered_at`). Thread: + `can_release`, `can_reopen`, `can_change_due`. События: `released`, `reopened`, `due_changed` (body = новый срок или ""), `restored`. Уведомления `supply_claimed`, `manager_message`. Миграция `2026-12-04-request-notice-kinds-v1`.
- `first_unread_message_id` может указывать на сообщение передачи (ссылка снабженца на него опирается); `unread_count` передачу не считает.
- F1 `request-status.ts`: сигнатуры из B-раздела + `parseServerDate`, `RequestLike`, `SupplyLike`. `RequestStatusChip`, `DueBadge`; модификаторы `crm-badge--overdue|--progress|--waiting|--neutral|--muted`.
- F3 `use-request-filters.ts`: `useRequestFilters`, `mineStorageKey`, `requestListQuery(filters)`, `matchesPreset(record, preset, now)`. Пресет `waiting` = pending + claimed. `activeCount` считает подборку, поиск и этап (без «Мои/Все»).
- F4 `useRequestData(path, revision, {poll, keepPrevious})` — `path` полный (`/api/...`).
- F2 `CrmSheet`, `CrmFab`. Токены `--crm-overdue`, `--crm-today`, `--crm-progress` (+ `-text`), `--crm-sheet-surface`.

### T05 (очередь снабжения)
- `SupplyQueue({items, tab, onTab, currentUserId, selectedId, companyId, hrefFor, claimingId, notice, onClaim})`; `QueueTab = 'free'|'mine'|'all'|'answered'`; `queueTab(value)`, `tabOfCard(card, userId)`, `waitLabel(sentAt, now)`.
- URL `/supply`: `queue=free|mine|all|answered` — вкладка очереди; `tab` по-прежнему за «Карточка/Чат/Файлы». Без `queue` при открытой заявке вкладка выбирается по её статусу.
- Десктоп: очередь слева (17–22rem), заявка справа; карточка и чат в две колонки только от 2xl. `RequestTelegramSettings` показывается только на списке.
- Шапка открытой заявки (что нужно, клиент, контакт `tel:`, этап, срок, менеджер, чип) — в `supply-workspace.tsx`; липкая основная кнопка и заголовок чата — таск 03 в `request-chat.tsx`.

### T02 (стартовый экран заявок)
- Из `request-board.tsx` экспортируются `RequestRecord` (+ `supply_status|null`, `assignee_name`, `answered_at`, `answer_unread`, `activity_at`, `unread_count`, `last_message_id`), `Stage`, `Client`, `Detail`, `Listing`, `BoardProps`, `RequestSlotProps`. Новые поля API брать отсюда.
- `request-api.ts`: `requestsApi<T>(path, method, body?, signal?, companyId?)`, `requestErrorMessage(e)`, `requestUi` (строки классов). Импортировать отсюда, не из `request-board.tsx` (иначе цикл).
- `request-detail.tsx`: `RequestDetail(props + reloadList)` — слот чата получает только `reloadList`, слот сделки и действия карточки — `reloadAll`. После отправки сообщения история в карточке обновится только по опросу (15 с) — таск 03 может перезагружать деталь после отправки.
- `request-create-sheet.tsx`: `CreateRequestForm`, `ClientPicker` (код перенесён без изменения поведения). `request-list.tsx`: `RequestListItem`, `RequestList`, `RequestsEmpty`, `StageTabs`, `requestsCountLabel`, `isOverdue`. `requests-toolbar.tsx`: `RequestsToolbar`, `StageSettings`, `presetLabels`.
- `KanbanRequestCard` требует `now: Date`; колонка принимает `overdue: number`.
- Подписи (для e2e): кнопка настроек aria-label «Настройки заявок»; «Фильтры» / «Фильтры: N»; группы «Чьи заявки», «Вид», «Подборки»; searchbox «Поиск заявок». Селекта «Подборка» больше нет — подборки через URL `preset=` или чипы.
- `app-shell` мобильная шапка получает `data-collapsed` на `/crm`, `/requests`, `/supply`.
- Возврат `from=client` → `/crm?client=ID`. В коде карточку по `client=` открывает только SIRNICE; у СМ ТЕХНО — через `documents=`. Таск 04 подтверждает точный путь.
- Связь тасков 03 и 04: «Создать и передать в снабжение» (04) ведёт на `/requests?request=ID&handoff=1`; деталь (03) при `handoff=1` открывает форму передачи.

### T04 (создание и карточка клиента)
- `CreateRequestForm({prefilled, onCreated(record, {handoff: boolean}), onClose})` внутри `CrmSheet`; кнопки «Создать заявку» и «Создать и передать в снабжение». `ClientPicker({value, onChange})` — поиск по вводу, Enter ищет.
- `ClientRequestsPanel({clientId, canCreate})` — до 5 самых срочных заявок клиента, чип статуса и срок, пустое состояние с «Новая заявка».
- `NewClientRequestLink` → `/requests?client=ID&new=1&from=client`. «Создать и передать» → `/requests?request=ID&handoff=1&…&from=client&client=ID` (или `from=crm`). Ссылка из блока: `/requests?request=ID&from=client&client=ID`.
- Путь карточки клиента (`clientPath` в `request-board.tsx`): SIRNICE → `/crm?client=ID`; СМ ТЕХНО → `/crm?documents=ID` (у старой компании `client=` не читается, карточка открывается с раскрытым блоком документов).

### T03 (карточка заявки и переписка)
- `request-detail.tsx`: `requestStep(status, hasDeal): 0|1|2|3`, `managerPrimaryAction(input): {kind:'handoff'|'reply'|'answer'|'deal'; label} | null`, `RequestStepper({current})`; `RequestDetail` принимает `listed?: RequestRecord` (оркестратор передаёт запись из списка).
- `request-chat.tsx`: `Composer({mode, companyId, url, sent, close?, compact?, fileOnly?, bare?})`, `DuePicker`, `duePresets(now)`, `dueError(value, now)`, `localInputValue`, `operationKey(prefix)` (reopen — префикс `reopen-`), `RequestActionBar({mobile, children})`, `RequestChatBridgeContext {report, reloadDetail}`.
- `mobile-request-chat.tsx`: `SupplyAnswerCard`. `mobile-request-header.tsx`: проп `actions?`.
- Подписи: группа «Основное действие»; меню менеджера «Действия с заявкой», снабженца «Действия по заявке»; диалоги «Переместить заявку», «Изменить срок ответа», «Запросить повторно», «Передача в снабжение», «Ответ менеджеру», «Архивировать заявку»; регион «Ответ снабжения»; список «Ход заявки». Ряд этапов над открытой заявкой — кнопки (клик = перенос).
- Десктоп: основная кнопка в шапке рядом с «⋯»; телефон: липкая панель снизу. «Создать сделку» на телефоне видна дважды (основная кнопка и блок ответа).

### F1 (исправления по ревью)
- Подписи статуса снабжения — только из `managerStatus`/`supplyStatus`; `supplyLabels` удалён.
- Возврат в карточку СМ ТЕХНО: `/crm?documents=ID&section=overview` — `section=overview` открывает карточку без раскрытых документов (телефон — вкладка «Обзор» с блоком «Заявки»). SIRNICE: `/crm?client=ID`. Ссылка «Карточка клиента» на странице сделки пока ведёт на `/crm?documents=ID`.
