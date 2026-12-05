# Заметки разведки: заявки, КП, прайс, остатки (состояние main 48bfcee)

Только чтение. Код не менялся. Формат: путь:строка, имя. «не нашёл» = в коде этого нет.

## 1. Карта репозитория

### Стек и запуск
- Backend: FastAPI, один файл-вход `stock_sync_api.py` (3368 строк). Роутеры подключаются там же: `create_request_board_router` (:810), `create_request_supply_router` (:817), `create_request_deals_router` (:2170).
- Домен backend: `stock_sync_web/` (service.py, database.py, request_board.py, request_supply.py, request_deals.py, commercial_offers.py, crm_pipeline.py, crm_allocation.py, company_context.py, stock_valuation.py, assistant_service.py, warehouse_client_price.py, observer_access.py, settings.py). Схема склада и прайса: `stock_sync_desktop/database.py:26-184`.
- Frontend: `sm-techno-web/` (Next.js 16 App Router, React 19, TS, Tailwind 4). Страницы `app/`, компоненты `components/{requests,supply,crm,stock,navigation}`, клиент API `lib/api.ts`, типы `lib/types.ts`.
- Тесты: `tests/` (pytest), `tests/auth/` (фикстура `auth_api`), `sm-techno-web/tests/{crm,settings,e2e,support}` (vitest, Playwright, порты 18000/13000).
- БД: SQLite. Миграции: кортеж `WebDatabase.WEB_MIGRATIONS` (`stock_sync_web/database.py:499-520`), последняя запись `("2026-12-05-request-number-v1","_add_request_numbers")`. Проверка «уже применено» — `_migration_target_is_present` (`database.py:670+`). Запуск — `_run_web_migrations` в `BEGIN IMMEDIATE`.
- Таблицы КП (`commercial_offers`, `commercial_offer_lines`) НЕ в миграциях: они в строке `WEB_SCHEMA` (`CREATE TABLE IF NOT EXISTS`, database.py:121-185). Новая колонка в них потребует записи в `WEB_MIGRATIONS` и ветки в `_migration_target_is_present`.

### Две компании
- СМ ТЕХНО (CMT): `LEGACY_COMPANY_ID = 00000000000000000000000000000001`, БД `stock_sync.db`, `WebStockSyncService(onec_enabled=True)`, есть 1С, склады, остатки.
- SIRNICE (SRN) = «любая компания, не legacy». Своя БД `<каталог БД>/companies/<id>/stock_sync.db`, хранилище `<storage>/companies/<id>/{commercial_offers,documents}`. Создаётся `CompanyRegistry._new_service` с `onec_enabled=False` (`company_context.py:128-137`).
- `service.onec_enabled` — единственный кодовый переключатель. Он задаёт: `db.crm_allocation_enabled = not onec_enabled` (`service.py:76`); шаблон КП (`assets/templates/commercial_offer_template.xlsx` у СМ ТЕХНО и `company_commercial_offer_template.xlsx` у остальных); режим импорта прайса (SIRNICE `catalog_only`); видимость клиентов (аллокация менеджеров).
- По имени «sirnice» (casefold) компания определяется ТОЛЬКО для префикса номера заявки (`request_board.py:131-141`). У прочих тенантов номер заявки `None`.
- Выбор компании: заголовок `X-Company-Id` или query `companyId` (`stock_sync_api.py:693-700`). `CompanyRegistry.resolve(actor, company_id, allow_supplier)` → `CompanyContext(company_id, actor, service, timezone, capabilities, can_view_colleague_requests, company_name)`. `_selected_context` — ContextVar, `_company_service()` читает его.
- Роли в `platform_company_memberships`: admin, manager, observer, supplier, revoked. Для scoped-доступа manager → «user». `get_requests_context` пускает поставщика, `_get_current_user` нет (403).
- Frontend: `lib/company-context.ts`: `LEGACY_COMPANY_ID`, `withCompanyContext`, `withCompanyNavigation` (добавляет `companyId` только для не-legacy), `resolveTabCompany` (детальные маршруты `/commercial-offers/[id]`, `/requests/[id]` без параметра `companyId` считаются legacy).

## 2. Журнал КП

### Таблицы (`stock_sync_web/database.py`)
- `commercial_offers` (:121-143): `id, number TEXT NOT NULL` (уникального индекса НЕТ), `client_source DEFAULT 'local'`, `counterparty_id`, `crm_client_id`, `client_name_snapshot`, `offer_date`, `status DEFAULT 'Создано'`, `sent_at`, `sent_to`, `source_filename`, `source_path`, `output_path NOT NULL`, `notes`, `line_count`, `total_amount`, `created_by_user_id`, `created_at`, `updated_at`.
- `commercial_offer_lines` (:145-163): `id, offer_id, row_no, item_id, article, name, brand, qty, price_vat, amount_vat, delivery_time, note, warehouse_id, warehouse_name_snapshot`.
- `documents.commercial_offer_id` — FK из спецификаций (:165-185). `crm_deals.offer_id` UNIQUE FK (crm_pipeline.py).
- Индексы: database.py:1030-1032 (по дате создания, владельцу, строкам по КП).
- Таблицы истории/аудита КП: не нашёл. Ключа идемпотентности: не нашёл. Связи КП → заявка: не нашёл.

### Методы БД (`database.py`)
- `create_commercial_offer` (:2642): одна транзакция, вставка шапки и строк, статус «Создано».
- `list_commercial_offers` (:2719), `get_commercial_offer_bundle` (:2755).
- `mark_commercial_offer_sent` (:2805): статус «Отправлено», `sent_at`, `sent_to`, `notes` (если непусто). Для тенанта (`crm_allocation_enabled`) вызывает `crm_pipeline.record_offer_sent`.
- `delete_commercial_offer` (:2840).

### Два пути создания (`stock_sync_web/service.py`)
- Из Excel: `create_commercial_offer_from_excel` (:1416). Номер = stem имени файла (не уникален). Копирует исходник, генерирует выход, пишет БД под `storage_operation_lock`, при ошибке откат и чистка файлов. Читает `read_source_offer_lines` (обязательные поля article, name, qty, price_vat; `FIELD_ALIASES`).
- Из черновика: `create_commercial_offer_from_draft` (:1493). Номер = `f"КП-{now:%Y%m%d-%H%M%S}"` (секундная точность, возможны коллизии). Нумерации CMT/SRN для КП НЕТ: счётчик CMT/SRN есть только у заявок.
- `_parse_draft_offer_lines` (:1987) принимает camelCase и snake_case: `name, article|sku, qty|quantity, priceVat|price_vat|price, itemId, warehouseId, warehouseName, brand|categoryName, deliveryTime, note`. Валидация: конечные числа, qty>0, price>=0.
- `_resolve_commercial_offer_client` (:1860): `client_source` = manual / onec / local. Для local имя = `document_name or full_name`. Manual разрешён admin или legacy; в тенанте для не-admin идёт через `_require_record_client`. Также `_require_legacy_client_access`, `_require_legacy_client_active`.
- `_document_seller()` (:1408): для тенантов нужны наименование и ИНН продавца (`company_context.get_seller_requisites`, ключ настроек `local_seller_requisites`).
- `_commercial_offer_lines_to_document_lines` (:1969).

### Генератор (`stock_sync_web/commercial_offers.py`)
- `CommercialOfferLineInput` (frozen dataclass): `row_no:int, article:str|None, name:str|None, brand:str|None, qty:float|None, price_vat:float|None, amount_vat:float|None, delivery_time:str|None, note:str|None, item_id:int|None=None, warehouse_id:int|None=None, warehouse_name:str=""`.
- `generate_commercial_offer_workbook(*, template_path, output_path, lines, offer_number, client_name, offer_date, stateless=False, seller=None)` (:286). Только XLSX (openpyxl), лист «КП», строки с 13, колонки A..I. `stateless=True` даёт заголовок «Коммерческое предложение» без номера и клиента. Формат цены `#,##0.00 ₽`.
- Валюта зашита как RUB. Поля ставки НДС нет: `price_vat` = цена с НДС. PDF-генератора КП: не нашёл.

### Статусы и аудит
- Значения в БД: «Создано», «Отправлено» (русские строки). Frontend `StatusBadge` считает «Отправлено» при `status==="sent"` или наличии `sentAt`.
- Сохранение и отправка — разные действия (`mark-sent`). Аудита изменений нет. Для тенанта `mark_sent` пишет `crm_deal_activity` по связанной сделке.

### Видимость и права
- `list_commercial_offers_for_user` (service.py:1558), `get_commercial_offer_for_user` (:1562): legacy не-admin видит только свои КП; тенант фильтрует по аллоцированным клиентам (`_filter_client_records`, `_require_record_client`), поэтому КП с manual-клиентом в тенанте видит только admin.
- `mark_commercial_offer_sent_for_user`, `delete_commercial_offer_for_admin`, `resolve_commercial_offer_file_for_user` (kind output|source).
- Поставщик: 403 на все КП-маршруты. Наблюдатель: GET разрешены, остальное 403 («Наблюдателю доступен только просмотр.»).
- Особенность: `mark_sent` передаёт `is_admin = role=="admin"`, остальные маршруты используют `can_view_admin_data` (admin или наблюдатель-читатель).

### API (`stock_sync_api.py:2542-2679`)
- Сериализатор `_serialize_commercial_offer` (:461), camelCase: `id, number, clientSource, counterpartyId, crmClientId, clientName, offerDate, status, sentAt, sentTo, sourceFilename, notes, lineCount, totalAmount, createdByName, createdByUsername, createdAt, updatedAt, hasSourceFile`.
- `_serialize_commercial_offer_line` (:485): `id, offerId, rowNo, itemId, article, name, brand, qty, priceVat, amountVat, deliveryTime, note, warehouseId, warehouseName`. Детали: `{offer, lines}`.
- Маршруты:
  - `GET /api/commercial-offers` → `{items}`
  - `POST /api/commercial-offers/from-excel` (Form: `clientSource, clientId, clientName, notes, file`)
  - `POST /api/commercial-offers/from-draft` (JSON: `clientSource, clientId, clientName, notes, lines[]`)
  - `GET /api/commercial-offers/{id}`
  - `POST /api/commercial-offers/{id}/mark-sent` (JSON: `sentTo, notes`)
  - `DELETE /api/commercial-offers/{id}` (только admin)
  - `GET /api/commercial-offers/{id}/download/{kind}`
- Идемпотентности у from-draft и from-excel нет: повтор формы создаёт второе КП.

### Идемпотентный путь «артикулы → КП»
- `stock_sync_web/assistant_service.py` `generate_article_offer` (:642-758), маршрут `POST /api/crm/clients/{client_id}/article-offers` (`stock_sync_api.py:2764`, тело `articlesJobId, operationKey, preview`).
- Идемпотентность через таблицу `document_assistant_operations` (`begin_operation`/`finish_operation`/`mark_operation_unknown`, ключ `[A-Za-z0-9_-]{8,128}`; `assistant_repository.py:61,368-395`). Таблица связана FK с `document_assistant_jobs`, поэтому не универсальна.
- СМ ТЕХНО: сам создаёт КП по складам: `qty = min(запрошено, остаток склада)`, цена склада, примечание «склад · наличие».
- Тенант: возвращает только `draftLines` (цена = `catalog_price`, `warehouseId` null), КП создаётся позже через from-draft.

### CRM-сделки (`stock_sync_web/crm_pipeline.py`)
- `crm_deals(id, client_id, title, amount INTEGER (копейки), stage, offer_id UNIQUE, invoice_asset_id, invoice_number, version)`; `crm_deal_activity`.
- `STAGES = (contacted, requested, offer_sent, invoiced, won, lost)`. `CURRENT_DEALS`: стадия показывается как `offer_sent`, если у связанного КП есть `sent_at` и стадия contacted/requested.
- `save_deal` проверяет связь с КП (тот же клиент, КП не привязано к другой сделке), для стадии offer_sent нужен `sent_at`.

### Frontend КП
- `app/commercial-offers/page.tsx` — журнал. Колонки: номер, дата, клиент, статус, строк, сумма, автор, создано, действия. Ссылки на заявку нет. Удаление только admin. «Создать КП» скрыта у наблюдателя.
- `app/commercial-offers/[id]/page.tsx` — карточка и форма «отправлено» (скрыта у наблюдателя).
- `app/commercial-offers/new/page.tsx` (519 строк): SIRNICE (`companyId !== LEGACY_COMPANY_ID`) — режимы «Из каталога» (`app/commercial-offers/new/catalog-offer-lines.tsx`, `fetchStockCatalog` pageSize 30; строка добавляется с `priceVat = item.price`, `warehouseId` null, qty «1») и «Из Excel». СМ ТЕХНО — только Excel. Отправка: `createCommercialOfferFromDraft` или `createCommercialOfferFromExcel`, затем `router.push('/commercial-offers/{id}')`. Клиент из `fetchClients`; manual-клиент допустим при `!companyCatalog || isAdmin`. `DocumentExtractionPanel` + `generateClientArticleOffer` для сопоставления артикулов. Наблюдатель видит заглушку.
- `lib/api.ts`: `fetchCommercialOffers` (:1423), `fetchCommercialOfferDetails`, `createCommercialOfferFromDraft` (:1432), `createCommercialOfferFromExcel` (:1448), `markCommercialOfferSent`, `deleteCommercialOffer`, `downloadCommercialOfferFile`, `generateClientArticleOffer` (:1889), `fetchStockCatalog` (:589), `fetchClients` (:841), `requestJsonWithInit` (:467).
- `lib/types.ts`: `CommercialOffer` (:372), `CommercialOfferLine` (:413), `CommercialOfferDetails`, `CommercialOfferDraftLine` (:116: `lineId, itemId, article, name, brand, qty, priceVat, deliveryTime, note, warehouseId, warehouseName`), `ArticleOfferResolution`, `ArticleOfferResult` (:435+), `StockItem` (:22), `DraftLine` (:99), `CrmClient` (:139).
- `components/crm/client-deals-panel.tsx` ссылается на `/commercial-offers/{offerId}`; `lib/crm-pipeline-api.ts`: `Deal`, `dealStages`, `moneyFromKopecks`.

## 3. Заявки и снабжение

### Модель (`stock_sync_web/request_board.py`)
- `request_stages(id, name, position)`.
- `customer_requests(id, creator_user_id, creator_name, stage_id, client_id REFERENCES crm_clients ON DELETE SET NULL, client_name, contact_name, contact_phone, title, created_at, updated_at, archived_at, archive_reason, operation_key NOT NULL, UNIQUE(creator_user_id, operation_key), request_number TEXT)`.
- `request_events(id, request_id, kind, body, actor_user_id, actor_name, created_at)`.
- Номер (PR #82): `migrate_numbers` (:71) — колонка `request_number`, уникальный индекс `customer_requests_number_idx`, таблица `request_number_counter(id=1,last_number)`. `RequestBoard.allocate_number` (:131): CMT для legacy, SRN для компании с именем «sirnice», иначе None; `UPDATE ... RETURNING last_number` внутри транзакции создания; формат `PREFIX-%04d`. Миграция `2026-12-05-request-number-v1`. Описание: `docs/crm-request-numbers.md`.
- Позиций заявки (товар, количество, цена) НЕТ. Заявка = заголовок, контакт, клиент, стадия, чат. Структурированных данных о товарах не нашёл.
- Виды событий: created, client_linked, stage_changed, archived, restored, transferred, claimed, released, answered, reopened, due_changed, deal_created.

### Права (RequestBoard)
- `require_board` (admin/user/observer), `require_creator_role` (admin/user), `require_admin`, `_all_visible`, `_can_write`, `require_request` (404 если не видна, 403 при записи), `add_event`, `request_record` (добавляет `can_write`, `can_delete`, скрывает `operation_key`), `require_client`, `search_clients`.
- Видимость чужих заявок управляется `can_view_colleague_requests` (права участника компании).

### Маршруты заявок
- `GET/POST /api/requests/stages`, `PATCH /api/requests/stages/{id}`
- `GET /api/requests/clients?q=`
- `GET /api/requests?archived&stage_id&mine&q&client_id`
- `POST /api/requests` (`CreateRequest`: `contact_name, contact_phone, title, client_id, operation_key`; повтор с тем же ключом возвращает ту же заявку)
- `GET /api/requests/{id}` → `{request, events}`
- `PATCH /{id}/stage`, `PATCH /{id}/client`, `POST /{id}/archive`, `POST /{id}/restore`, `DELETE /{id}?confirm=true`

### Снабжение (`stock_sync_web/request_supply.py`, 678 строк)
- Таблицы: `request_supply(request_id PK, sent_at, due_at, assignee_user_id, assignee_name, claimed_at, answered_at)`, `request_messages(id, request_id, kind IN handoff|message|answer, body ≤4000, actor_*, operation_key, created_at, UNIQUE(request_id, actor_user_id, kind, operation_key))`, `request_attachments(message_id, filename, size, content BLOB)`, `request_reads`, `request_notification_events`.
- Ответ снабжения = сообщение `kind='answer'`: свободный текст + до 5 файлов (8 МиБ каждый, 24 МиБ всего) + срок `due_at` на уровне заявки. Структурных полей цена/количество/валюта/НДС/«себестоимость или продажа» НЕТ. Ответ только текстом разрешён (ошибка «Добавьте текст ответа или файл», если пусто всё).
- Маршруты: `GET /api/supply`, `POST /api/supply/{id}/claim`, `/release`, `POST /api/requests/{id}/supply/reopen`, `PATCH /api/requests/{id}/supply/due`, `POST /api/requests/{id}/handoff`, `POST /api/supply/{id}/answer` (multipart `operation_key, body, due_at, files, expected_answer_id`), `GET|POST /api/{requests|supply}/{id}/messages`, `/messages/operation`, `/messages/read`, `/files/{file_id}`.
- Идемпотентность: `operation_key` на (заявка, автор, kind). Повтор возвращает тот же `message_id`, при другом содержимом 409.
- Статус: `add_supply_state` (:87) → `supply_status` none/pending/claimed/answered, `answer_unread`, `unread_count`, `first_unread_message_id`, `activity_at`; `_options` → `can_handoff/can_chat/can_claim/can_answer/can_release/can_reopen/can_change_due/can_read_mark`.
- Роли: снабжение работает для supplier/admin; роль менеджера — со scope «requests». `/api/supply` НЕ входит в `OBSERVER_READ_ROUTES`.
- Уведомления: `_notify` + `queue_notification`; виды supply_requested, supplier_message, supply_answered, supply_claimed, manager_message (миграция `2026-12-04-request-notice-kinds-v1`, ADR 0014). Новый вид уведомления = новая миграция (пересборка `request_notification_events` и `request_telegram_outbox`).

### Сделка из заявки (`stock_sync_web/request_deals.py`)
- Таблица `request_deals(request_id PK → customer_requests ON DELETE CASCADE, deal_id UNIQUE → crm_deals)`.
- `GET /api/requests/{id}/deal` → `{deal: {id,title,stage} | {id} (поставщик) | null, canCreate}`.
- `POST /api/requests/{id}/deal` (:74): `require_creator_role`, транзакция `immediate`: `INSERT crm_deals(client_id,title,amount=0,stage='requested')`, `crm_deal_activity`, `request_deals`, `UPDATE customer_requests.updated_at`, событие `deal_created` «Сделка №{id}». Идемпотентно по PK `request_id` (operation_key нет): повтор возвращает существующую сделку. Требует `client_id` (иначе 409 «Привяжите клиента к заявке.»), активную заявку (иначе 409 «Заявка в архиве.»), `require_client`. Образец для будущей связи заявка↔КП.
- Стадия сделки в сводке = `offer_sent`, если связанное КП отправлено (`_linked_deal`, LEFT JOIN commercial_offers).

### Frontend заявок (`sm-techno-web/components/requests/`)
- `request-board.tsx`: типы `Stage, Client, BoardEvent, RequestRecord, Listing, Detail, RequestSlotProps, BoardProps`; ревизии `listRevision/detailRevision/stagesRevision`; `clientPath` (legacy `/crm?documents=ID&section=overview`, иначе `/crm?client=ID`).
- `request-detail.tsx`: `requestStep(status, hasDeal)` (шаги Создана/Снабжение/Ответ/Сделка), `managerPrimaryAction` (виды handoff/reply/answer/deal; после ответа: «Открыть ответ» если непрочитан, иначе «Создать сделку» при клиенте и без сделки), `labels` видов событий, шторки меню (move/client/due/reopen/archive/delete), `createDeal()` через `requestsApi('/{id}/deal','POST')`, слот `renderDeal` внутри `SupplyAnswerCard` как children.
- `request-deal.tsx` (`RequestDeal`, `DealPanel`: GET/POST сделки, кнопка «Создать сделку»), `requests-workspace.tsx` (связывает `RequestChat` + `RequestDeal`).
- `request-api.ts`: `requestsApi<T>(path='', method='GET', body?, signal?, companyId?)` (ставит `X-Company-Id`, префикс `/api/requests`), `requestErrorMessage`, `requestUi`.
- `use-request-data.ts`: `useRequestData<T>(path, revision, {poll, keepPrevious})`, опрос 15 с, `isAccessLoss`.
- `request-status.ts`: `parseServerDate`, `managerStatus`, `supplyStatus`, `dueView`, `urgencyRank`, `sortByUrgency`, `sortSupplyQueue`, типы `SupplyKey/StatusView`. Подписи статусов только отсюда (ADR 0009).
- `request-create-sheet.tsx` (`CreateRequestForm`, `ClientPicker` — поиск через `/api/requests/clients?q=`, задержка 300 мс), `request-create-attempt.ts` (идемпотентная попытка создания, PR #81).
- `components/supply/`: `supply-api.ts` (`SupplyState, SupplyCard, ChatMessage{id,kind,body,actor_*,created_at,files}, Thread` + can_*, `supplyRequest`, `lookupRequestOperation`, `supplyDate`), `request-chat.tsx` (Composer, `operationKey`, `DuePicker`, `RequestChatBridgeContext`), `mobile-request-chat.tsx` (`SupplyAnswerCard`), `supply-queue.tsx`, `supply-workspace.tsx`, `request-drafts.ts`.
- `components/crm/client-requests-panel.tsx`: блок «Заявки» в карточке клиента (`/api/requests?client_id=`).

### Недавние PR по коду
- #82 (e941758): нумерация заявок (`allocate_number`, миграция `2026-12-05-request-number-v1`, `docs/crm-request-numbers.md`).
- #81 (f1b7858): 11 правок ревью CRM: черновики привязаны к пользователю и циклу ответа, идемпотентная попытка создания, проверки устаревших карточек внутри транзакции.
- #80: в коде только e2e и правки UI (`request-supply.spec.ts`, переключатель компании). Ответ только текстом backend поддерживал и раньше.

## 4. Прайс и остатки

### Схема (`stock_sync_desktop/database.py:26-184`)
- `items(id, onec_key, sku, sku_normalized, name, print_name, category_name, group_name, unit_key, unit_name, price REAL, is_local, created_at, updated_at)`.
- `stock_balances`; `warehouses(id, name UNIQUE, external_code, is_active)`; `item_warehouse_balances(item_id, warehouse_id, quantity, price, rack, cell, UNIQUE(item_id, warehouse_id))` (цена по складу есть); `order_reservations`.
- Понятий «подтверждённая цена продажи», «ставка НДС у товара», «тип цены», «источник цены»: не нашёл.
- Флаг «склад в клиентском прайсе»: `stock_sync_web/warehouse_client_price.py` (`app_settings` ключ `warehouse_client_price:{id}`, по умолчанию включён; `decorate_warehouses`, `set_client_price`, `filter_client_price_rows`), `PATCH /api/warehouses/{id}/client-price`.

### Различие компаний
- СМ ТЕХНО: импорт остатков (`read_stock_import_bundle`, `import_stock_rows`) со складами и количествами, `onec_key`.
- SIRNICE: импорт `catalog_only`, чистый прайс: `quantity` принудительно 0, `item_warehouse_balances` не заполняются, цена только в `items.price`. Складов и остатков в SIRNICE по факту нет.

### Эндпоинты
- `GET /api/stock/catalog` (search, category, warehouse_id, only_in_stock, page, page_size≤100, sort_order) → `{items, total, page, pageSize, categories, groups, summary}`. `_serialize_item` (stock_sync_api.py:183): `catalogRowKey = "{id}:{warehouseId|no-warehouse}"`, `rowWarehouseId/Name/Quantity`, `warehouses[]`.
- `GET /api/stock/items/{id}`; `GET /api/price/template|snapshot|client-export`; `POST /api/price/import/preview|import` (admin); `/api/warehouses`.

### «Оценка остатков» (`stock_sync_web/stock_valuation.py`, роутер `/api/stock/valuation`)
- `POST /intake`, `/table-intake`, `/resolve` (тело `{rows:[{article, requestedQty, sourceRow}]}`).
- `build_valuation_result` использует `db.lookup_stock_articles` (только `is_local=1`, резервы не учитываются; цена = цена склада, иначе каталожная). Ответ: `{offerWorkbook, offerExport{includedRows, excludedNoPriceRows, warnings}, resolvedAt, articleResolution[{status matched|not_found|ambiguous|zero_stock|duplicate, variants[{itemId, warehouseId, warehouseName, physicalStock, price}]}], workbook}`.
- Оба Excel отдаются base64, без сохранения. `offerWorkbook` = stateless-шаблон КП (без номера и клиента, qty = физический остаток по складу, цена склада, позиции без положительной цены исключаются).
- Права: `_authorize` → `require_document_reader` (user/manager/admin/observer).

### Frontend
- `components/stock-page.tsx` («Остатки», `/stock`, 2492 строки): `draftLines: DraftLine[]` в localStorage (`saveStockDraftLinesToStorage`, ключ привязан к пользователю и, для не-legacy, к компании), кнопка «Добавить в счет» → `/work-with-invoice`.
- «Добавить в КП» (`addSelectedItemToCommercialOfferDraft`, ~:811) пишет `CommercialOfferDraftLine` в localStorage ключ `sm-techno-commercial-offer-draft` (`lib/storage.ts:7,193-221`), но НИЧЕГО его не читает: `loadCommercialOfferDraftLinesFromStorage` вызывается только внутри `stock-page.tsx`, `/commercial-offers/new` его не читает. Сейчас кнопка ведёт в тупик. Строка черновика: `priceVat = selectedItem.price`, склад id/имя.
- `app/work-with-price/page.tsx` (2975 строк): `adminOnly` (admin или наблюдатель-читатель); пункт навигации `adminOnly: true`, менеджер туда не попадает. Правка товаров и цен склада, импорт, удаление.
- `components/stock/stock-valuation-panel.tsx` («Расценка артикулов»: Excel и Excel по шаблону КП), `stock-valuation-entry.tsx`, `lib/stock-valuation-api.ts`.
- НДС: `lib/vat.ts` (DEFAULT_VAT_PERCENT 22); настройки `vat_percent=22`, `vat_included`, `sum_includes_vat` в `stock_sync_web/settings.py`.
- Навигация (`components/navigation/app-navigation.tsx`): Прайсы (Остатки, Работа с прайсом [adminOnly], Работа со счетом [requiresWrite], Заказы), Коммерческие предложения (Создать КП [requiresWrite], Журнал КП), CRM (CRM, Заявки, Снабжение [supplyBoard]).

## 5. Клиенты
- `crm_clients` (database.py:75-119): `name, legal_type, document_name, full_name, inn, kpp, ..., contact_person, phone, crm_owner_user_id, crm_archived_at, linked_counterparty_id, sync_status, ...`.
- Правило AGENTS.md: в печатных формах и снапшотах только `document_name`/`full_name`, не `name`.
- Заявки: `RequestBoard.require_client` (не-admin → `CrmRepository._require_client_access`; имя = `COALESCE(NULLIF(document_name,''),NULLIF(full_name,''),name)`), `search_clients` (тенант: `CrmAllocationRepository.client_scope`; legacy: `linked_counterparty_id IS NOT NULL OR crm_owner_user_id = actor`).
- `stock_sync_web/crm_allocation.py`: `CrmAllocationRepository.can_view_company_records` (admin или наблюдатель-читатель), `client_scope`, `require_client`, `current_manager`; таблица `crm_client_allocations(client_id, manager_user_id, ended_at, ...)`.
- КП для локального клиента хранит `crm_clients.id` в `crm_client_id` — то же пространство id, что `customer_requests.client_id`.
- `WebStockSyncService.list_clients` объединяет контрагентов 1С (только legacy) и локальных клиентов; тенант фильтрует по аллокации.

## 6. Права и границы
- Компания: любой запрос идёт в контексте одной компании (`X-Company-Id`/`companyId`), БД и хранилище раздельные. Смешивания данных между компаниями нет по построению.
- Менеджер (scoped «user»): создаёт заявки и КП, видит свои заявки (чужие — по `can_view_colleague_requests`); КП: legacy только свои, тенант — по аллоцированным клиентам. Сделку из заявки создаёт создатель или admin.
- Снабженец (supplier): `get_requests_context` пускает; видит только заявки, переданные в снабжение (`request_was_sent`); в сделке видит только id; на КП-маршрутах 403; нет доступа к прайсу.
- Наблюдатель: `observer_access.OBSERVER_READ_ROUTES` (только GET), остальное 403, `PRAGMA query_only=ON`. `/api/supply` в списке нет. КП GET разрешены.
- Admin: всё, плюс удаление КП, импорт прайса, «Работа с прайсом».
- Склады: границы по складам для менеджера/КП в коде не нашёл (флаг «склад в клиентском прайсе» влияет на экспорт прайса; влияет ли на `GET /api/stock/catalog` — не проверял).

## 7. Тесты и seed
- Backend: `tests/test_commercial_offers.py` (генератор, from-draft, from-excel, delete, очистка, безопасность путей), `tests/test_company_catalog_documents.py`, `tests/auth/test_company_catalog_offer.py` (весь поток SIRNICE: импорт каталога → article-offers preview → from-draft → mark-sent → download), `tests/auth/test_request_board.py`, `test_request_supply.py`, `test_request_supply_actions.py`, `test_request_deals.py` (параметризован legacy/sirnice, параллельное создание), `test_requests_access.py`, `test_observer_role.py`, `tests/stock_valuation/test_valuation.py`. Фикстура `tests/auth/conftest.py` `auth_api` (`INITIAL_ADMIN_PASSWORD="admin-test-password"`); пример создания пользователей и ролей — начало `test_request_board.py`.
- Frontend vitest: `sm-techno-web/tests/crm/request-*.test.*`, `supply-queue.test.tsx`, `requests-start.test.tsx`; образец экрана с моками: `tests/settings/request-access-loss.test.tsx`.
- E2E (`sm-techno-web/tests/e2e/`): `request-board`, `request-supply`, `request-chat-history`, `supply-queue`, `desktop-requests`, `client-request-link`, `crm-company-parity`, `stock-valuation`, `observer-role`, `warehouse-client-price`. Проекты chromium-390/1280/1600, порты 18000/13000 (`playwright.auth.config.ts`).
- Seed `tests/support/run_auth_backend.py`: пользователи `admin`, `operator` (роль user), `supplier` (membership в legacy); компания «SIRNICE» (`operation_key="observer-e2e-company"`) и один CRM-клиент «Клиент SIRNICE для просмотра». КП, каталога, остатков и цен в seed НЕТ ни в одной компании: для e2e по КП и прайсу seed придётся расширять.

## 8. Подводные камни
- Номер КП не уникален и не общий с заявками; `КП-YYYYMMDD-HHMMSS` может совпасть в одну секунду. Для CMT/SRN-номера КП нужен свой счётчик (по образцу `request_number_counter`) и уникальный индекс.
- Нет идемпотентности у from-draft и from-excel: двойной submit = два КП. Рабочий образец: `operation_key` в заявках (`UNIQUE(creator_user_id, operation_key)`) и `document_assistant_operations`.
- Таблицы КП вне `WEB_MIGRATIONS`. Новая колонка или таблица = запись в `WEB_MIGRATIONS` + ветка в `_migration_target_is_present`; проверка на копии рабочей БД и backup перед выпуском (AGENTS.md).
- `customer_requests.client_id` ON DELETE SET NULL; `request_deals` каскадом по заявке.
- Время заявок — наивная UTC-строка; только `parseServerDate`, не `new Date(строка)`.
- Непрочитанные: `unread_count` не считает `kind='handoff'`, `first_unread_message_id` может на них указывать; правило в двух местах (`request_board.py list_requests`, `request_supply.py add_supply_state`), менять только вместе.
- Имена URL-параметров `/requests` (`mine, preset, q, stage, layout, request, client, new, from, handoff`) и `/supply` (`queue, tab`) переименовывать нельзя (ADR 0012).
- Возврат к клиенту: SIRNICE `/crm?client=ID`, СМ ТЕХНО `/crm?documents=ID&section=overview` (`clientPath`, ADR 0013).
- Подписи статусов только из `request-status.ts`; запросы через `requestsApi`, не из `request-board.tsx` (цикл импортов).
- `resolveTabCompany`: `/commercial-offers/[id]` без `companyId` открывается как legacy. Ссылки на КП из заявки SIRNICE строить через `withCompanyContext`.
- Кнопка «Добавить в КП» на «Остатки» пишет в localStorage, который никто не читает (тупик).
- `mark_sent` использует `role=="admin"`, остальные КП-маршруты `can_view_admin_data` (разные правила).
- `next dev`/`build` переписывают `sm-techno-web/AGENTS.md` и `next-env.d.ts`: вернуть `git checkout -- ...`.
- Полный pytest на Windows даёт 2 известных сбоя вне заявок (`os.geteuid`, фильтр `tarfile`).
- Валюта КП зашита RUB, ставки НДС в строке КП нет (цена с НДС).
- Оценка остатков не учитывает резервы и отбрасывает позиции без цены.

## 9. ТОЧНЫЕ ИМЕНА (шпаргалка)
- Backend файлы: `stock_sync_web/{commercial_offers,request_board,request_supply,request_deals,crm_pipeline,crm_allocation,company_context,stock_valuation,assistant_service,warehouse_client_price,observer_access}.py`, `stock_sync_web/{service,database}.py`, `stock_sync_api.py`.
- Таблицы: `commercial_offers`, `commercial_offer_lines`, `customer_requests`, `request_events`, `request_stages`, `request_supply`, `request_messages`, `request_attachments`, `request_reads`, `request_notification_events`, `request_deals`, `request_number_counter`, `crm_deals`, `crm_deal_activity`, `crm_clients`, `crm_client_allocations`, `items`, `item_warehouse_balances`, `warehouses`, `document_assistant_operations`, `platform_company_memberships`, `app_settings`.
- Функции КП: `create_commercial_offer_from_draft`, `create_commercial_offer_from_excel`, `_parse_draft_offer_lines`, `generate_commercial_offer_workbook`, `CommercialOfferLineInput`, `mark_commercial_offer_sent`, `_resolve_commercial_offer_client`.
- Функции заявок: `RequestBoard.allocate_number`, `require_request`, `require_client`, `add_event`, `add_supply_state`, `request_was_sent`, `convert` (POST deal), `_linked_deal`.
- API: `/api/commercial-offers[...]`, `/api/requests[...]`, `/api/supply[...]`, `/api/requests/{id}/deal`, `/api/stock/catalog`, `/api/stock/valuation/resolve`, `/api/crm/clients/{id}/article-offers`.
- Миграции: `WebDatabase.WEB_MIGRATIONS`, `_migration_target_is_present`, последняя `2026-12-05-request-number-v1`.
- Frontend: `lib/api.ts` (`createCommercialOfferFromDraft`, `fetchStockCatalog`, `fetchClients`), `lib/types.ts` (`CommercialOfferDraftLine`, `StockItem`, `DraftLine`), `components/requests/{request-api,use-request-data,request-status,request-detail,request-deal,request-board,request-create-sheet,request-create-attempt}`, `components/supply/*`, `app/commercial-offers/{page,[id]/page,new/page,new/catalog-offer-lines}.tsx`, `components/stock-page.tsx`, `app/work-with-price/page.tsx`, `lib/company-context.ts` (`withCompanyContext`, `LEGACY_COMPANY_ID`), `lib/storage.ts` (`sm-techno-commercial-offer-draft`).

## 10. Открытые вопросы
- Q1: Нумерация КП CMT/SRN: общий счётчик с заявками или отдельный? Префиксы только для legacy и «sirnice» (как у заявок) или для любого тенанта? Что с КП из Excel, где номер = имя файла?
- Q2: Ответ снабжения сейчас только текст/файл. Нужна ли структурированная цена (с признаком «закупка/продажа», НДС, валюта) или КП создаётся с ручным вводом цены после текстового ответа?
- Q3: У заявки нет позиций. Откуда берутся позиции КП: вводит менеджер при создании КП, или заявка получает свои позиции (новая таблица) из прайса и остатков?
- Q4: Что значит «подтверждённые цены продажи» для КП без снабжения: в коде такого флага нет. Это любая цена `items.price` (SIRNICE) или цена склада (СМ ТЕХНО)?
- Q5: Связь заявка↔КП: один к одному или одна заявка → несколько КП (версии)? Образец `request_deals` даёт 1:1 по PK заявки.
- Q6: Где хранить связь: колонка `commercial_offers.request_id` или отдельная таблица `request_offers`? Любой вариант требует миграции и ветки в `_migration_target_is_present`.
- Q7: Менеджер СМ ТЕХНО в КП видит только свои; в тенанте по аллокации клиентов. Должен ли КП, созданное из чужой видимой заявки, видеть коллега?
- Q8: Склады: нужна ли граница «менеджер видит только свои склады»? В коде её нет.
- Q9: Менеджеру недоступна «Работа с прайсом» (adminOnly). Нужен ли ему выбор позиций из прайса в заявке/КП (через `/api/stock/catalog` доступно)?
- Q10: Что делать с «Добавить в КП» на «Остатки»: подключить черновик к `/commercial-offers/new` или заменить новым потоком «в заявку»?
- Q11: Наблюдатель и снабженец: должны ли видеть номер и статус КП в заявке (поставщик на КП получает 403)?
- Q12: Статус КП в заявке: брать «Создано/Отправлено» из `commercial_offers.status` или вводить новые статусы (черновик/согласовано/отклонено)? Аудита КП сейчас нет.
