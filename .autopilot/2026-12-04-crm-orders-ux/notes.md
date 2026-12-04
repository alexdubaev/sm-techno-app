# Заметки исследования: Заявки и Снабжение (состояние кода на 37dbc7e, ветка codex/crm-orders-ux)

Ничего в коде не менялось. Номера строк относятся к текущему рабочему дереву. Пометки: [П] подтверждено чтением кода, [Г] гипотеза (нужна проверка в браузере/тестом).

## 1. Где что лежит (frontend, папка sm-techno-web)

### Маршруты (route group `app/(crm-workspace)/`, добавлена коммитом 3e531b1)
- `layout.tsx` (14 строк): `AppShell` + контейнер `crm-request-ui crm-layout max-w-[1500px]` + `CrmSectionNav` (в Suspense). Один layout на все три раздела, меню не перемонтируется.
- `crm/page.tsx` -> `CrmWorkspaceRoute` (components/crm/crm-workspace-route.tsx).
- `requests/page.tsx` -> `RequestsWorkspace`. `requests/deal/[requestId]/page.tsx` -> `RequestDealDestination scope="requests"`.
- `supply/page.tsx` (читает `?request=` на сервере, валидирует id) -> `SupplyWorkspace`. `supply/deal/[requestId]/page.tsx` -> `RequestDealDestination scope="supply"`.
- Доступ по ролям в `components/auth-provider.tsx:380-390`: supplier вне `/supply` перенаправляется (`SupplierHomeRedirect`), не-admin/не-supplier на `/supply` видит «Доска снабжения недоступна».

### Компоненты заявок (components/requests/)
- `request-board.tsx` (649 строк, ядро): типы `RequestRecord`, `Stage`, `Client`, `Listing`, `Detail`; хук `useData` (82-101); `ClientPicker` (107), `CreateForm` (131), `StageSettings` (209), `RequestDetail` (252), `RequestCard` (361, мобильные карточки и десктопный список), `CompanyBoard` (399, состояние и раскладка).
- `request-kanban.tsx`: десктопная доска (`hidden md:grid`), `KanbanRequestCard`, колонки `minmax(16rem,1fr)`, drop-зоны. Цвет маркера этапа по индексу.
- `requests-workspace.tsx`: связывает `RequestBoard` со слотами `RequestChat` и `RequestDeal`, `RequestTelegramSettings` как `headerSettings`.
- `mobile-request-header.tsx`: хук `useMobileRequestViewport` (media `(width < 48rem)`, `null` на сервере), вкладки карточки `card|chat|files` (параметр `tab`), `RequestMessageId` (число | `answer` | `unread`, параметр `message`), липкая шапка с позвонить/назад.
- `request-deal.tsx`: панель «Создать сделку» (`DealPanel`) и страница-назначение `RequestDealDestination`.
- `new-client-request-link.tsx` (8 строк): ссылка «Новая заявка» из карточки клиента. Подключена в `components/crm-workspace.tsx:1476` (десктоп) и `components/crm/mobile/mobile-client-detail.tsx:408` (телефон), обе только при `canEditWorkspace`.

### Снабжение и переписка (components/supply/)
- `supply-workspace.tsx` (148): `SupplyWorkspace` (проверка роли admin/supplier), `SupplyBoard` (список трёх очередей), `SupplyRequestDetail`.
- `request-chat.tsx` (578): `RequestChat` -> `RequestConversation`. `Composer` (33-129: handoff / messages / answer, файлы, фото с камеры, due), опрос сообщений, догрузка истории, отметка прочтения, `claim()`, мобильная ветка (448-521) и десктопная (523-577).
- `mobile-request-chat.tsx`: `MobileSupplySummary`, `MobileFileList`, `MobileChatAttachment`, `PhotoPreview` (Dialog + защищённая загрузка).
- `supply-api.ts`: типы `SupplyCard`, `SupplyState`, `Thread`, `ChatMessage`; `supplyRequest` (заголовок `X-Company-Id`, таймаут 60 с); `supplyDate` (добавляет `Z` к наивной UTC-дате); localStorage-счётчик прочтения для наблюдателя (`readObservedRequest`/`markObservedRequest`).
- `use-visible-request-cursor.ts`: курсор «реально видимого» сообщения (IntersectionObserver) для отметки прочтения.
- `components/settings/telegram/request-telegram-settings.tsx` (108): `<details>` со статусом Telegram, показывается на досках заявок и снабжения (не наблюдателю).

### CRM (components/crm/*)
- `crm-section-nav.tsx` (37): три вкладки «Клиенты / Заявки / Снабжение», `crm-panel`, `aria-label="Разделы CRM"`.
- `crm-workspace-route.tsx` (35): десктоп всегда `CrmWorkspace`; телефон: `?client|documents` -> `CrmWorkspace`, `?view=clients` -> `CrmWorkspace` с кнопкой «Требуют внимания», иначе `MobileCrmHome`.
- `crm/mobile/*`: `mobile-crm-home.tsx` («Требуют внимания», события message/answer/deadline из `GET /api/requests`), остальное относится к клиентам (workspace, detail, sheets, фильтры, импорт).
- Десктопный CRM целиком в `components/crm-workspace.tsx` (>1500 строк).
- Навигация приложения: `components/navigation/app-navigation.tsx` (группа «CRM»: `/crm` с `sidebarLabel: 'Клиенты'`, `/requests`, `/supply` с `supplyBoard: true`), `components/mobile/mobile-bottom-nav.tsx` (док; `/requests` и `/supply` подсвечивают пункт `/crm`), `components/app-shell.tsx:80-125` (supplier видит только пункт снабжения; пункт снабжения только admin/supplier).

### Стили стекла
- `app/crm-surfaces.css` (164 строки): всё под `.crm-request-ui`. Классы: `crm-panel` (39), `crm-control` (64), `crm-card` (71, 87), `crm-tab[aria-current]` (81), `crm-badge` + `--ready`/`--due` (104-112), `crm-field` (114), `crm-sticky` (99), `crm-message(--own)` (88-94), `crm-drop-ready/active` (133-134), `crm-desktop-panel` (57), переопределения `app-action-button(--secondary|--danger)` (136-161). Правило 3e531b1: на телефоне `.crm-layout:has([data-mobile-request-detail]) > nav {display:none}` скрывает меню разделов в карточке заявки.
- `app/glassy.css` (668): тема `html[data-ui-theme='glassy']`, общие `app-action-button*` (183-230), радиус `--app-control-radius` (12 px).
- `app/globals.css` (670): базовые переменные и классическая тема.
- Хуки/lib: `lib/api.ts` (`requestJsonWithInit`, `ApiRequestError`, `fetchCrmContacts`, `downloadApiFile`), `lib/company-context.ts` (`withCompanyContext`, `getActiveCompanyId`, `CompanyRole = admin|manager|observer|supplier`), `lib/crm-pipeline-api.ts` (`dealStages`), `hooks/use-mobile.ts` (другой хук, заявки используют `useMobileRequestViewport`).

## 2. Backend

Файлы: `stock_sync_web/request_board.py` (доска), `request_supply.py` (снабжение и переписка), `request_deals.py` (сделка), `request_notifications.py` (Telegram), `company_context.py` (роли и компании), `database.py` (миграции). Роутеры подключены в `stock_sync_api.py:810, 817, 818, 2170`; контекст `get_requests_context` (738) разрешает supplier (`allow_supplier=True`).

### Роли
- Во фронте `admin | manager | observer | supplier`. В бэкенде `_scoped_role`: manager и revoked -> `"user"` (`company_context.py` ~`_scoped_role`). Не путать: тесты и сид используют роль `user`.
- admin: видит все, пишет во все, создаёт/переименовывает этапы, удаляет, может взять в работу и ответить (ответ только если уже есть исполнитель).
- user (manager): создаёт заявки; видит чужие только при `can_view_colleague_requests` (поле членства, по умолчанию 1, выдаёт админ); пишет только в свои (`_can_write`: creator_user_id == actor).
- observer: только чтение всех заявок; непрочитанные считает локально в localStorage (`can_read_mark = false`).
- supplier: только `/api/supply*` и файлы/сообщения/`deal` по переданным заявкам; в `/api/requests` (список) доступа нет (`require_board` -> 403).

### Эндпоинты доски (`/api/requests`, `request_board.py`)
- `GET /stages` -> `{stages:[{id,name,position}]}`.
- `POST /stages` `{name}` и `PATCH /stages/{id}` `{name}` (только admin, уникальность без учёта регистра, 409). Удаления и перестановки этапов нет. Этап id=1 «Новые» создаётся миграцией и жёстко подставляется новым заявкам (`INSERT ... VALUES (?, ?, 1, ...)`, строка 300).
- `GET /clients?q=&client_id=` -> `{clients:[{id,name,phone,contact_person}]}`; `name` = `document_name` -> `full_name` -> `name`; для менеджера область по `CrmAllocationRepository.client_scope` или владельцу; `client_id` возвращает ровно одного через `require_client`. Лимит 30.
- `GET ?archived=&mine=&stage_id=&q=` -> `{requests:[RequestRecord], can_create, can_manage_stages}`. `can_create = role in {user, admin}`, `can_manage_stages = admin`. Сортировка `updated_at DESC, id DESC`. Поиск `q` только по title/contact_name/contact_phone/client_name, в Python после выборки всех строк, без лимита и пагинации. `stage_id` есть в API, фронт не использует.
- `POST ` `{contact_name, contact_phone, title, client_id, operation_key}` -> `{request}`. Идемпотентно по `(creator_user_id, operation_key)`. Если задан клиент: имя контакта = переданное -> `contact_person` -> имя клиента; телефон берётся у клиента, только если поле `contact_phone` вообще не передано. Без клиента имя контакта обязательно (422). События `created` и `client_linked`.
- `GET /{id}` -> `{request, events:[{id,kind,body,actor_name,created_at}]}`.
- `PATCH /{id}/stage` `{stage_id}`; `PATCH /{id}/client` `{client_id}` (409, если клиент уже привязан и другой); `POST /{id}/archive` `{reason}`; `DELETE /{id}?confirm=true` (admin, жёсткое удаление с каскадом). Разархивации нет.
- Типы событий истории: `created, stage_changed, client_linked, archived, transferred, claimed, answered, deal_created`.

### RequestRecord (форма ответа)
Из таблицы: `id, creator_user_id, creator_name, stage_id, client_id, client_name, contact_name, contact_phone, title, created_at, updated_at, archived_at, archive_reason` (без `operation_key`) плюс `can_write` (не в архиве и право записи), `can_delete` (admin). В списке добавляется `due_at`, `first_unread_message_id` и, если заявка передана в снабжение, поля сводки: `supply_status` (`pending|claimed|answered`), `last_message_id`, `unread_count`, `personal_message_count`. Для не переданных заявок `supply_status/unread_count` отсутствуют (фронт: `?? 0`). В списке нет `assignee_name` и признака «передана» отдельным полем (только через `supply_status`).

### Снабжение (`request_supply.py`)
- `GET /api/supply` (admin, supplier) -> `{requests:[{id,title,contact_name,client_name,creator_name,updated_at,sent_at,due_at,assignee_name,answered_at, supply_status,last_message_id,unread_count,personal_message_count,first_unread_message_id}]}`. Только не в архиве. Сортировка: неотвеченные выше, затем срок (пустой в конце), затем `sent_at DESC`. Без фильтров, поиска, лимита.
- `POST /api/supply/{id}/claim` (взять в работу; атомарно, 409 «уже взяли», повтор тем же исполнителем даёт ok). Событие `claimed`. Снять с себя и переназначить нельзя.
- `POST /api/requests/{id}/handoff` (multipart: `operation_key, body, due_at, files`): создаёт `request_supply` и сообщение `handoff`. Владелец заявки или admin, только один раз (`state is None`). Событие `transferred`. Комментарий и файлы необязательны.
- `POST /api/supply/{id}/answer` (multipart): итоговый ответ, нужен текст или файл; ставит `answered_at`; только назначенный исполнитель или admin при наличии исполнителя; один раз. Событие `answered`.
- `GET|POST /api/{requests|supply}/{id}/messages` (страницы по 50, `?before=`), `POST .../messages/read` `{message_id}`, `GET .../files/{file_id}` (octet-stream, attachment). Ответ `Thread`: `messages, before, supply{sent_at,due_at,assignee_name,claimed_at,answered_at}|null, can_handoff, can_chat, can_claim, can_answer, can_read_mark, personal_message_count`.
- Права (`_options`, 233-247): `can_handoff` = scope requests, владелец/admin, не передана, не в архиве. `can_chat` в scope requests = владелец/admin после передачи; в scope supply = admin или назначенный исполнитель (то есть supplier не может писать до «Взять в работу»). `can_claim` = нет исполнителя (в том числе admin). `can_read_mark = role != observer`.
- Вложения: до 5 файлов, 8 МБ на файл, 24 МБ суммарно, проверка сигнатур, хранятся BLOB в SQLite.
- Статус: `answered_at` -> answered, иначе `claimed_at` -> claimed, иначе pending (SQL в `add_supply_state`, 80-107).

### Сделка (`request_deals.py`)
- `GET /api/requests/{id}/deal` -> `{deal: {id}|{id,title,stage}|null, canCreate}`; supplier видит только номер. `POST /api/requests/{id}/deal`: нужен привязанный клиент, не архив, идемпотентно, создаёт `crm_deals(stage='requested', amount=0)` + запись активности + `request_deals`, событие `deal_created`.

### Telegram (`request_notifications.py`)
- Необязательно, включает admin для компании (`PUT /api/requests/telegram/settings`), сотрудник привязывает личный чат (`POST/DELETE /link`, `GET /status`). Outbox + воркер (`TelegramWorker`, интервал 4 с, до 3 попыток).
- События (`NOTICE`): `supply_requested` (получатели все привязанные supplier компании, admin не получает), `supplier_message` и `supply_answered` (только создатель заявки). Уведомлений о взятии в работу, о сообщении менеджера снабженцу и о смене срока нет [П].

### Таблицы БД (на компанию; у СМ ТЕХНО и SIRNICE отдельные БД)
- `request_stages(id, name UNIQUE NOCASE, position UNIQUE)`.
- `customer_requests(id, creator_user_id, creator_name, stage_id FK, client_id FK->crm_clients ON DELETE SET NULL, client_name, contact_name, contact_phone, title, created_at, updated_at, archived_at, archive_reason, operation_key, UNIQUE(creator_user_id, operation_key))`. `client_name` — снимок на момент привязки (не обновляется при переименовании клиента).
- `request_events(id, request_id CASCADE, kind, body, actor_user_id, actor_name, created_at)`.
- `request_supply(request_id PK, sent_at, due_at, assignee_user_id, assignee_name, claimed_at, answered_at)`.
- `request_messages(id, request_id->request_supply, kind IN handoff|message|answer, body, actor_*, operation_key, created_at, UNIQUE(request_id, actor_user_id, kind, operation_key))`; `request_attachments(message_id, filename, size, content BLOB)`; `request_reads(request_id, user_id, message_id)` (курсор «прочитано до»); `request_notification_events(request_id, message_id UNIQUE, kind, recipient_user_id)`.
- `request_deals(request_id PK, deal_id UNIQUE->crm_deals)`; Telegram: `request_telegram_settings/nonces/links/worker/outbox`.
- Все даты наивные UTC (`utc_now()`), кроме `due_at` (ISO с `+00:00`).

### Миграции
- Механизм: `WebDatabase.WEB_MIGRATIONS` в `stock_sync_web/database.py` (509-518), таблица `web_schema_migrations(version, applied_at)`, `_run_web_migrations` (587-608), проверка наличия таблиц `_migration_target_is_present` (657-670). Миграции заявок: `2026-12-03-request-board-v1`, `-request-supply-v1`, `-request-deals-v1`, `-request-telegram-v1`. Каждая вызывает `migrate(conn)` модуля с `CREATE TABLE IF NOT EXISTS`. Новое поле = новая запись в `WEB_MIGRATIONS` + ветка в `_migration_target_is_present` + `ALTER TABLE ... ADD COLUMN` (образец: `_add_manager_invoice_details`). Тест реестра: `tests/test_web_migration_registry.py`.

### Мультикомпания
- Заголовок `X-Company-Id` (фронт: `withCompanyContext` в ссылках, `companyId` в `useAuth`). Доски, стадии, переписка, сделки живут в БД выбранной компании. Интерфейс СМ ТЕХНО и SIRNICE одинаковый; при смене компании компоненты пересоздаются по `key={companyId}`.

## 3. Поток данных по шагам

| Шаг | Фронт | Бэк |
|---|---|---|
| Создание с доски | кнопка «Новая заявка» (request-board.tsx:551), `CreateForm` (131), POST `/api/requests` с `operation_key`; затем `router.replace(/requests?request=ID)` (573) | `request_board.py:278` |
| Создание из карточки клиента | `NewClientRequestLink` -> `/requests?client=ID` (без `new=1`, без `from=crm`); `CompanyBoard` грузит `/api/requests/clients?client_id=` (427), показывает `CreateForm` с `prefilled`; контакт и телефон подтягиваются через `fetchCrmContacts` (151) | `GET /clients?client_id` (`require_client`), создание как выше |
| Создание с телефонной CRM-главной | `MobileCrmHome` ссылки `/requests?new=1&from=crm` (mobile-crm-home.tsx:87); после создания добавляется `&from=crm` (573), «назад» ведёт на `/crm` | то же |
| Привязка клиента позже | действие «Привязать клиента» в `RequestDetail` (313), `PATCH /{id}/client` | `link_client` 335 |
| Смена этапа | кнопка «Переместить» (select), drag-n-drop на десктопе (`move`, 454-484: сначала GET заявки, сверка этапа, затем PATCH) | `move_request` 317 |
| Передача в снабжение | кнопка «Отправить в снабжение» -> `Composer mode=handoff` (комментарий, срок, файлы) (`request-chat.tsx:429-432, 463, 480, 571`), POST `/api/requests/{id}/handoff` | `send(...)` 349, событие `transferred`, уведомление `supply_requested` |
| Взятие в работу | кнопка «Взять в работу» (`claim()` 391, видна при `can_claim`) на странице заявки в `/supply`, в списке такой кнопки нет | `claim` 333, событие `claimed` |
| Переписка/файлы | `Composer mode=messages` (compact на телефоне), опрос каждые 15 с, пометка прочтения по видимым сообщениям (362-389) | `/messages`, `/messages/read`, `/files/{id}` |
| Ответ снабжения | «Подготовить итоговый ответ» (512, 573) -> `Composer mode=answer`, POST `/api/supply/{id}/answer` | `send` kind=answer, `answered_at`, уведомление `supply_answered` создателю |
| Возврат менеджеру | карточка с бейджем «Ответ готов» (request-board.tsx:385, request-kanban.tsx:66), подборка «Ответы снабжения» (view=answers), «Требуют внимания» на телефоне (`getEvents`), ссылка `message=answer` | `supply_status='answered'` в списке |
| Сделка | `RequestDeal` -> «Создать сделку» (request-deal.tsx:487-537), страница `/requests/deal/ID` | `request_deals.py` |
| Архив | «В архив» с причиной (RequestDetail 314, 325), подборка «Архив» | `archive_request` 352; снабжение скрывает архивные из `/api/supply` |
| Удаление | только admin: «Удалить» -> `DELETE ?confirm=true` (327) | `delete_request` 367 (каскад) |

## 4. Подозрительные места и вероятные ошибки

### Логика и ошибки
- F1 [П] Enter в поле поиска клиента внутри формы создания создаёт заявку. `ClientPicker` (request-board.tsx:107-129) вставлен внутрь `<form onSubmit=submit>` в `CreateForm` (184-206). У input нет своего обработчика Enter, а кнопка «Найти клиента» имеет `type="button"`. Неявная отправка формы нажмёт «Создать заявку» (кнопка активна, `busy || loadingContact` ложно) и отправит заявку без клиента. На телефоне клавиша «Перейти» делает то же самое. В `RequestDetail` форма действия «Привязать клиента» (318) защищена только тем, что кнопка отключена при `!client`.
- F2 [П] Фильтры не живут в URL. `view`, `mine`, `query`, `submittedQuery`, `selectedStage` — локальный `useState` (request-board.tsx:412-416). Остаются при переходе заявка <-> доска (компонент тот же), но теряются при перезагрузке, при переходе на `/requests/deal/…`, при открытии ссылки в новой вкладке и при возврате из `/crm`. Параметр `stage` в URL используется только для телефонного этапа.
- F3 [П] Смена фильтра/поиска показывает полную загрузку. `useData` возвращает `undefined`, пока `result.path !== path` (100), поэтому при каждом изменении `archived/mine/q` список пропадает (`RequestKanban loading`, «Загрузка заявок…»), даже если данные уже были. Тот же эффект при пустом `q` -> непустой.
- F4 [П] Лишние запросы. `reload()` (вызывается после каждой отметки прочтения, отправки, claim) увеличивает один `revision`, который входит в `useData` для `/stages`, списка, карточки и `/clients` (423-429) — один просмотр сообщений = POST read + 3 GET. Плюс три независимых опроса по 15 с на открытой заявке: список (poll), карточка (poll), сообщения чата. `GET /api/requests` отдаёт все заявки без лимита, поиск идёт в Python по всем строкам.
- F5 [П] На карточке менеджера нет статуса снабжения кроме «Ответ готов» и срока. «Ждёт принятия» и «В работе» и исполнитель не отображаются (`RequestCard` 385-389, `KanbanRequestCard` 66-70), хотя `supply_status` в списке есть. `assignee_name` в `/api/requests` вообще не отдаётся. Менеджер не видит, взяли ли его запрос.
- F6 [П] «Ответ готов» и вхождение «Ответ» в «Требуют внимания» (mobile-crm-home.tsx:43) не гасятся после прочтения: условие только `supply_status==='answered'`, отметки «ответ просмотрен» нет. Завершённые заявки остаются в «Требуют внимания» навсегда, пока их не архивируют.
- F7 [П] Нет обратных действий снабжения: снять с себя/переназначить исполнителя, вернуть на доработку, повторно передать после ответа (`can_handoff` требует `state is None`, `can_answer` один раз), изменить срок или отозвать передачу. Если ответ ошибочный, остаётся только писать в чат.
- F8 [П] Этап и снабжение не связаны: передача, взятие, ответ не двигают заявку по этапам, менеджер переносит вручную. Архивирование заявки в процессе скрывает её у снабженца без уведомления, а `claim`/`send` дают 409 «Заявка в архиве». Разархивации нет вообще (ни API, ни кнопки).
- F9 [П] Очередь снабжения (supply-workspace.tsx:257-274): нет поиска, фильтра «Мои», «Просроченные», сортировки по сроку на клиенте; на телефоне три секции идут одна под другой (`lg:grid-cols-3` без переключателя), список «Ответы отправлены» растёт без ограничения. Бейдж «Ответить до» показывается и у уже отвеченных (268). Кнопки «Взять в работу» в карточке списка нет, нужно открыть заявку. supplier видит чужие заявки в работе (нет фильтра по исполнителю).
- F10 [П] Нет Telegram-уведомлений: менеджер -> снабженец (сообщение), «взята в работу», изменения срока; admin не получает `supply_requested` (`_eligible`: только `supplier`).
- F11 [П] Ссылка из карточки клиента теряет контекст. `NewClientRequestLink` (new-client-request-link.tsx:7) ведёт на `/requests?client=ID`, а не `…&new=1&from=crm`. После создания `fromCrm=false` (request-board.tsx:408-409, 573), поэтому «назад» ведёт на «К доске заявок», а не в карточку клиента. Кнопка «Новая заявка» в шапке скрыта при `clientId` (551), «Отмена» уходит на доску (577). Если `can_create=false` (observer), параметр `client` молча игнорируется без сообщения.
- F12 [П] Тесты не покрывают поток «заявка из карточки клиента» (нет ни одного теста, который открывает `?client=`; в `grep` по tests встречаются только ссылки `/requests?new=1&from=crm` и `request=…`).
- F13 [П] Телефон и контакт при создании: `contact_name` отправляется как `contact ?? primaryContact?.name ?? ''` (request-board.tsx:172), хотя в форме показывается `client.contact_person || client.name`. Если контакта нет, имя на сервере берётся из `contact_person`/`name`; на экране и в данных могут разойтись (мелочь, поведение корректно).
- F14 [П] `operation_key` один на открытую форму (141, 166). После неудачной отправки с валидной ошибкой тот же ключ подходит для повтора, но если первый запрос на самом деле прошёл, повтор вернёт старую заявку с прежними полями (правка текста не сохранится). Редкий кейс.
- F15 [Г] Гонка при быстрой смене этапа/drag: защита `movePending` ref есть, но `listing` не обновляется оптимистично, пока не придёт `reload()` и ответ списка (до сотен мс видна старая колонка).
- F16 [Г] `updated_at` двигается только при stage/client/archive/deal. Сообщения чата `customer_requests.updated_at` не обновляют, поэтому сортировка «по обновлению» не поднимает заявки с новой перепиской и ответом.

### UX телефон
- U1 [П] Стартовый экран `/requests` на телефоне (`CompanyBoard` 545-645): заголовок и кнопки «Обновить», «Новая заявка»; блок Telegram (`<details>`); `StageSettings` (для admin, 579, `<details>`); форма фильтров целиком (поиск + «Найти» + «Подборка» + «Только мои»); переключатель этапов со стрелками; только потом карточки. Это и есть перегруз: заявки появляются ниже фолда. Дополнительно верхнее меню разделов (`CrmSectionNav`, 3 крупные кнопки по 44 px) и нижний док.
- U2 [П] Этапы на телефоне переключаются только стрелками «Предыдущий/Следующий этап» (614-622), без вкладок/счётчиков по всем этапам и без «Все активные». Заявки одного этапа за раз.
- U3 [П] Перенос по этапам на телефоне только через форму «Переместить» с select в карточке; drag недоступен (`hidden md:grid` для доски). Быстрых действий на карточке в списке нет (позвонить, перенести, взять в работу).
- U4 [П] Черновик сообщения и формы передачи теряются при переключении вкладок «Чат/Файлы/Карточка»: `Composer` хранит `text/due/files` в собственном `useState` и размонтируется вместе с вкладкой (request-chat.tsx:36-41, 463-480, 515-517). Для handoff на вкладке «Карточка» и на «Чате» формы разные экземпляры.
- U5 [П] `CrmSectionNav` на `/crm` (телефон, главная «Требуют внимания») не подсвечивает ни одну вкладку: `area='crm'`, `clients=false` -> `active='crm'` не совпадает ни с одним `id` (crm-section-nav.tsx:21-23).
- U6 [П] Для supplier меню разделов показывает единственную вкладку «Снабжение» (фильтр 25-27), бесполезная панель 56 px.
- U7 [П] `MobileCrmHome` грузит `GET /api/requests` без `mine`: admin и менеджер с видимостью коллег видят события по всем заявкам; нет опроса (только ручное «Обновить»); у supplier главная `/crm` недоступна (редирект в `auth-provider`), но компонент для него не проверяется [Г].
- U8 [П] Страница сделки `/requests/deal/ID` (request-deal.tsx:506-516) показывает только «Сделка №N, название, этап» без ссылки на карточку клиента/сделку в CRM: тупик.
- U9 [П] «Привязать клиента» требует нажатия «Найти клиента» (нет автопоиска по вводу, нет списка последних клиентов), поле поиска пустое по умолчанию.
- U10 [Г] Заголовок h1 «Заявки» и кнопки в `crm-panel` дублируют название раздела, уже подсвеченное в меню разделов.

### UX десктоп
- D1 [П] Фильтры: широкая форма-панель над доской (поиск, «Найти», «Подборка» select, чекбокс), а «Настроить этапы» и Telegram в отдельном ряду выше. Поиск работает только по кнопке «Найти»/Enter, не по вводу.
- D2 [П] «Только мои» выключено по умолчанию. Менеджер с видимостью коллег видит все заявки; решение Q2: сделать «Только мои» по умолчанию для менеджера.
- D3 [П] При открытой заявке (`requestId !== null`) слева остаётся список с фильтрами (`aside` 610-643), сверху полоса «Этапы заявок» как зоны сброса (598-608) — отдельная логика drop на этапы без карточек.
- D4 [П] Доска: колонки без лимитов высоты прокрутки, без счётчика срочности, без сворачивания, цвет маркера по индексу (меняется при вставке этапов); этапы нельзя удалить и переставить.
- D5 [П] Десктоп дублирует разметку: `RequestCard` и `KanbanRequestCard` — два разных компонента почти с одним содержанием; мобильный и десктопный список для открытой заявки — третий вариант.

## 5. Тесты

### Frontend (vitest, jsdom)
- `npm run test:auth` — `vitest.auth.config.ts`: `tests/auth/**`, `tests/stock/**`, `tests/crm/**`. Относящиеся к теме: `tests/crm/mobile-attention.integration.test.tsx` (события «Требуют внимания», наблюдатель), `tests/crm/request-chat-participants.test.tsx`, `tests/crm/workspace-permissions.integration.test.tsx`, `tests/auth/desktop-sidebar-menu.integration.test.tsx` и `mobile-navigation.integration.test.tsx` (меню/док, обновлён в 3e531b1), `tests/auth/role-gates.integration.test.tsx`.
- `npm run test:settings` — `vitest.settings.config.ts`: `tests/settings/request-access-loss.test.tsx` (RequestBoard с моками `/api/requests`, `/stages`, потеря доступа), `request-telegram.test.tsx`.
- Node-тесты `tests/*.test.mjs` (`tests/navigation-links.test.mjs`, `tests/crm-page.test.mjs` обновлён в 3e531b1).
- Прочее: `npm run lint` (oxlint), `npm run lint:ci` (baseline `lint-baseline`, 28 диагностик по приёмке 12-03), `npx tsc --noEmit --incremental false`, `npm run build`.

### Playwright e2e (`npm run test:auth:e2e`)
- Запуск: `tests/support/run-isolated-playwright.mjs` строит минимальное окружение (allowlist переменных) и генерирует случайный Fernet-ключ `SM_TECHNO_CREDENTIAL_KEY`, затем `playwright test --config playwright.auth.config.ts`. Не передавать рабочие настройки 1С.
- `playwright.auth.config.ts`: `testDir tests/e2e`, 1 worker, без ретраев, таймаут 30 с; два webServer: изолированный FastAPI (`python tests/support/run_auth_backend.py`, порт 18000) и `npm run dev` Next.js (порт 13000, `BACKEND_API_BASE_URL=http://127.0.0.1:18000`); три проекта по ширине 390, 1280 и 1600 (Desktop Chrome).
- `tests/support/run_auth_backend.py` (из корня репозитория): временный каталог `sm-techno-auth-e2e-*`, `create_test_environment` (временные SQLite/storage), пароль admin `admin-e2e-password`, пользователь `operator` (роль `user`, пароль `operator-e2e-password`), `supplier` (`supplier-e2e-password`, членство supplier в основной компании), вторая компания SIRNICE с одним клиентом «Клиент SIRNICE для просмотра». Дополнительно фикстуры документов и банка.
- Сценарии заявок: `request-board.spec.ts` (менеджер создаёт, переносит, архивирует; на 390 использует кнопку «Следующий этап», селект «Подборка», кнопки «Переместить»/«В архив»), `desktop-requests.spec.ts` (доска, drag-n-drop этапа, форма «Новая заявка»), `request-supply.spec.ts` (передача без вложений, фото, скачивание ответа, deep link `message=`), `request-chat-history.spec.ts` (старое сообщение за пределами последней страницы), `crm-company-parity.spec.ts` (телефонная CRM, ссылки `/requests?new=1&from=crm`, SIRNICE), `crm-section-navigation.spec.ts` (меню разделов), `observer-role.spec.ts`, `glassy-theme.spec.ts`. Любая переработка подписей («Подборка», «Следующий этап», «Новая заявка», «Только мои») потребует правки этих сценариев.
- `npm run test:manager:e2e` — отдельный сценарий кабинета менеджера (`playwright.manager-review.config.ts`).

### Backend (pytest)
- По AGENTS.md: `python -m pytest tests/auth -q --strict-markers`, затем `python -m pytest tests -q --strict-markers`. Для заявок: `tests/auth/test_request_board.py` (жизненный цикл, право просмотра коллег, документное имя клиента), `test_request_supply.py` (приём, приватная переписка, handoff без вложений), `test_requests_access.py` (supplier, отзыв доступа, grant коллег), `test_request_deals.py` (идемпотентная сделка), `test_request_telegram.py`; `tests/test_crm_api.py`; `tests/test_web_migration_registry.py`. Фикстура `auth_api` в `tests/auth/conftest.py`.
- По приёмке 12-03 на кандидате: tests/auth 193 passed (Windows, Python 3.10), полный Linux-набор 1150 passed / 22 skipped; frontend auth 300, settings 109, Node 86 (данные прошлой сборки, актуальность не перепроверялась).

## 6. Что изменил коммит 3e531b1 «Keep CRM section navigation stable across workspace routes» (как сейчас в коде)

- Route group `(crm-workspace)`: `AppShell` и `CrmSectionNav` вынесены в общий `layout.tsx`, поэтому меню разделов не перемонтируется при переходах между `/crm`, `/requests`, `/supply` (e2e `crm-section-navigation.spec.ts` проверяет `isConnected` исходного узла и неизменность координат меню). Страницы больше не оборачивают себя в `AppShell`; `app/requests/`, `app/supply/`, `app/crm/` перенесены (`git mv`).
- `crm-section-nav.tsx`: без пропсов, активный раздел по `usePathname()` и `useSearchParams()`; `clients` активен на `/crm` на десктопе всегда, на телефоне только при `client`/`documents`/`view=clients`; панель получила `crm-panel mb-3 p-2`. Подсказка: на телефонной главной `/crm` ни одна вкладка не активна (U5).
- `crm-workspace-route.tsx`: собственный `matchMedia` заменён на `useMobileRequestViewport` (breakpoint `< 48rem`, раньше `max-width: 767px`); десктоп всегда `CrmWorkspace` (без внутреннего меню); телефон: деталь клиента/документы -> `CrmWorkspace`, `view=clients` -> кнопка «Требуют внимания» + `CrmWorkspace`, иначе `MobileCrmHome`.
- `requests-workspace.tsx` и `request-board.tsx`: удалены встроенная мобильная навигация CRM/Клиенты/Заявки/Снабжение и десктопный `CrmSectionNav` в шапке; контейнер секции стал `grid w-full ... pb-4 md:gap-4` (без `max-w-[90rem]`, `px`, `py` — отступы даёт layout); ряд настроек (`headerSettings`, `StageSettings compact`) получил `empty:hidden` и скрывается при открытой заявке на телефоне. Оба компонента задают `data-mobile-request-detail` на секции, когда открыта заявка.
- `supply-workspace.tsx` (минимум правок): убраны встроенная навигация и верхние отступы, контейнер `crm-request-ui grid w-full ...`.
- `mobile-crm-home.tsx`: встроенный `CrmSectionNav` из шапки удалён (меню теперь из layout).
- `mobile-bottom-nav.tsx`: пункт дока определяется как `isNavItemActive` либо, для путей `/requests` и `/supply`, пункт `/crm` (иначе подсвечивался бы «Ещё»); `PrimaryLink` получает булево `active`.
- `app-navigation.tsx`: `AppNavItem.sidebarLabel` (в боковом меню `/crm` называется «Клиенты», в доке «CRM», `app-shell.tsx:432`); группа «Клиенты» теперь содержит только `/clients`; новая группа «CRM» = `/crm`, `/requests`, `/supply` (прежняя «Заявки и снабжение» удалена).
- `app/crm-surfaces.css`: `html:has(.crm-layout) { scroll-behavior:auto }`, на десктопе `scrollbar-gutter: stable` (против сдвига меню), на телефоне при открытой заявке (`[data-mobile-request-detail]`) прямой потомок `nav` layout скрывается.
- Тесты, затронутые коммитом: `desktop-sidebar-menu.integration.test.tsx`, `crm-page.test.mjs`, `mobile-attention.integration.test.tsx` (убран мок/ожидание встроенной навигации), новый e2e `crm-section-navigation.spec.ts` (проходит все четыре раздела на 390/1280/1600 и Back).

## 7. Ограничения доработки, важные для планирования

- Менять backend, схему и API разрешено (бриф, Q3), но только аддитивными миграциями в `WEB_MIGRATIONS`; обновлять фронт, бэк и тесты в одном таске.
- Правило наименования клиента: `document_name`/`full_name`, не `name` (в `request_board` уже так: `COALESCE(NULLIF(document_name,''), NULLIF(full_name,''), name)`).
- Новые зависимости не добавлять; стекло и классическая тема обе остаются рабочими; радиус 12 px и общие классы `crm-*`/`app-action-button*` менять централизованно в `crm-surfaces.css`/`glassy.css`.
- Связь «создать заявку из карточки клиента» держится на двух входах: `NewClientRequestLink` (десктоп `crm-workspace.tsx:1476`, телефон `mobile-client-detail.tsx:408`) и параметры `client`, `new`, `from` в `CompanyBoard` (404-410, 548-578). Любая переработка стартового экрана обязана сохранить разбор `?client=`, `?new=1`, `?from=crm`.
