# Границы и правила проекта

Каждый исполнитель и ревьюер читает этот файл первым, затем `notes.md` (карта кода с точными именами).

## Правила проекта (не пересматривать)

- Работа только в worktree `D:\codex\sm-techno-request-quotes`, ветка `codex/request-quotes`. Не трогать основной checkout `D:\codex\sm-techno-app`, рабочую БД `stock_sync.db`, `storage/`, настройки 1С, Telegram. Тесты — на временных БД/storage и синтетическом Fernet-ключе. Без merge в main, без деплоя, без push.
- `.venv` в worktree нет: `D:/codex/sm-techno-app/.venv/Scripts/python.exe -m pytest ...` (запуск из корня worktree). Frontend: `cd sm-techno-web`; если нет `node_modules` — `npm ci`.
- После `next dev`/`next build`: `git checkout -- sm-techno-web/AGENTS.md sm-techno-web/next-env.d.ts`, не коммитить их.
- Не ломать остатки, резервы, счета, заказы, склады, импорт Excel. Добавление позиций и КП **не пишут** в `stock_balances`, `item_warehouse_balances`, `order_reservations`.
- Клиент в печатных формах и снапшотах — только `document_name`/`full_name` (`name` лишь как аварийный fallback для старых пустых данных).
- Схема — только аддитивная миграция `2026-12-05-request-offers-v1` в `WebDatabase.WEB_MIGRATIONS` + ветка в `_migration_target_is_present`. Существующие таблицы не пересобирать, CHECK `request_notification_events` не трогать.
- Время заявок — наивная UTC-строка; на фронте только `parseServerDate` из `components/requests/request-status.ts`. Подписи статусов снабжения — только оттуда (ADR 0009).
- Запросы к `/api/requests*` — через `requestsApi` (`components/requests/request-api.ts`), не из `request-board.tsx`. Данные заявки — `useRequestData`.
- Имена URL-параметров `/requests` и `/supply` не переименовывать (ADR 0012). Новый параметр `/commercial-offers/new?request=ID` — новый маршрут, допустим.
- Ссылки на детальные страницы SIRNICE строить через `withCompanyContext`/`withCompanyNavigation` (`lib/company-context.ts`), иначе `/commercial-offers/[id]` откроется как СМ ТЕХНО.
- Новых npm-зависимостей нет. Обе темы («Стекло», «Классическая») рабочие. Мобильная ширина 390 px — первый класс, не «потом».
- `AGENTS.md` и `CONTEXT.md` владельца не менять (предложения — в отчёт).
- Договорились (из PROGRESS.md, дословно):
  - У СМ ТЕХНО и SIRNICE одинаковый интерфейс и разные данные. Доски, переписка, файлы и непрочитанные работают без Telegram. Сделка и передача в снабжение — отдельные действия.
  - Для создания заявки достаточно клиента или имени контакта. Передача в снабжение допускает пустой комментарий и отсутствие вложений. Этапы доски настраиваемые.
  - «Заказы» в CRM — это разделы «Заявки» и «Снабжение», не заказы 1С.
  - Телефон: старт — список по срочности с переключателем «Список / Доска». Десктоп: доска этапов с компактным поиском и чипами.
  - «Мои» по умолчанию у менеджера, у admin и наблюдателя «Все».
  - Для заявок и снабжения можно менять backend, API и схему: «Q3 можно трогать и изменять все что потребуется».
- Слово «Подборка» уже занято (подборки-фильтры `/requests`). Для корзины — «Выбранные позиции», для строк заявки — «Позиции».

## Команды проверки

- Python: `D:/codex/sm-techno-app/.venv/Scripts/python.exe` (в worktree своего `.venv` нет), запуск из корня worktree.
- Backend, один файл: `D:/codex/sm-techno-app/.venv/Scripts/python.exe -m pytest tests/auth/test_request_lines.py -q --strict-markers`.
- Backend, проверка таска: `... -m pytest tests/auth -q --strict-markers` и `... -m pytest tests/test_commercial_offers.py tests/stock_valuation -q --strict-markers`. Полный `pytest tests` на Windows даёт 2 известных сбоя окружения (`os.geteuid`, фильтр `tarfile`) — не считаются.
- Frontend (из `sm-techno-web`; если нет `node_modules` — `npm ci` один раз): один файл `npx vitest run --config vitest.auth.config.ts tests/crm/<файл>`; таск — `npx vitest run --config vitest.auth.config.ts tests/crm tests/settings`, `npm run lint:ci`, `npx tsc --noEmit --incremental false`; таск 04 и 05 — ещё `npm run build` (после — `git checkout -- sm-techno-web/AGENTS.md sm-techno-web/next-env.d.ts`).
- E2E (PowerShell, из `sm-techno-web`, порты 18000/13000 свободны): `$env:SM_TECHNO_TEST_PYTHON='D:\codex\sm-techno-app\.venv\Scripts\python.exe'; npm run test:auth:e2e -- --project=chromium-390 --project=chromium-1600 tests/e2e/<spec>`.
- Коммиты делает оркестратор, не исполнитель.

## Границы, решённые в спецификации

Роль менеджера в backend — `user`. JSON `/api/requests*` и `/api/supply*` — snake_case; JSON `/api/commercial-offers*` — camelCase (как сейчас).

### B0. Схема — миграция `2026-12-05-request-offers-v1`

```sql
CREATE TABLE request_line_batches (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
  actor_user_id INTEGER NOT NULL,
  operation_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(request_id, actor_user_id, operation_key)
);
CREATE TABLE request_lines (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
  batch_id INTEGER REFERENCES request_line_batches(id) ON DELETE SET NULL,
  position INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('stock','catalog','price','valuation','manual')),
  item_id INTEGER,
  article TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  brand TEXT NOT NULL DEFAULT '',
  unit_name TEXT NOT NULL DEFAULT '',
  qty REAL NOT NULL CHECK (qty > 0),
  warehouse_id INTEGER,
  warehouse_name TEXT NOT NULL DEFAULT '',
  stock_qty_snapshot REAL,
  sale_price_vat REAL,                       -- продажная цена с НДС из прайса; NULL = нет подтверждённой
  price_source TEXT NOT NULL CHECK (price_source IN ('warehouse','catalog','none')),
  needs_supply INTEGER NOT NULL DEFAULT 0 CHECK (needs_supply IN (0,1)),
  note TEXT NOT NULL DEFAULT '',
  supply_purchase_price_vat REAL,            -- закупочная цена от снабжения; НИКОГДА не копируется в sale_price_vat
  supply_delivery_time TEXT NOT NULL DEFAULT '',
  supply_note TEXT NOT NULL DEFAULT '',
  supply_answer_message_id INTEGER REFERENCES request_messages(id) ON DELETE SET NULL,
  added_by_user_id INTEGER, added_by_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX request_lines_request_idx ON request_lines(request_id, position);
CREATE TABLE request_offers (
  offer_id INTEGER PRIMARY KEY REFERENCES commercial_offers(id) ON DELETE CASCADE,
  request_id INTEGER NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
  created_by_user_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX request_offers_request_idx ON request_offers(request_id);
CREATE TABLE commercial_offer_operations (
  actor_user_id INTEGER NOT NULL,
  operation_key TEXT NOT NULL,
  offer_id INTEGER NOT NULL REFERENCES commercial_offers(id) ON DELETE CASCADE,
  payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (actor_user_id, operation_key)
);
```
(Если `request_messages`/`customer_requests` создаются вне `WEB_SCHEMA`, миграция обязана выполняться после них — исполнитель проверяет порядок, как у `2026-12-05-request-number-v1`.) Миграция идемпотентна и проходит на БД с существующими КП и заявками; таблицы ровно одна копия в обеих компаниях (тенантная БД получает миграцию тем же механизмом).

### B1. Позиции заявки — `stock_sync_web/request_lines.py` (новый модуль)

Владеет: `request_lines`, `request_line_batches`, разрешением цены/склада/остатка по прайсу, правами на позиции. Скрывает SQL и правило цены.

```python
class RequestLineInput(TypedDict, total=False):
    source: Literal['stock','catalog','price','valuation','manual']   # обяз.
    item_id: int | None          # обяз. для всего, кроме manual
    warehouse_id: int | None     # СМ ТЕХНО: склад строки; SIRNICE: None
    qty: float                   # обяз., > 0, конечное, ≤ 1e6
    needs_supply: bool | None    # None → по умолчанию (sale_price_vat is None)
    note: str                    # ≤ 500
    # только для manual:
    name: str                    # обяз. для manual, 1..300
    article: str; brand: str     # ≤ 120

class RequestLines:
    def __init__(self, db, board: RequestBoard): ...
    def list(self, ctx, request_id: int) -> dict          # {lines, can_edit}; для supplier — фильтр и скрытие цен
    def add(self, ctx, request_id: int, lines: list[RequestLineInput], operation_key: str) -> dict  # {lines, added_ids}
    def add_in_tx(self, conn, ctx, request_id: int, lines, operation_key: str) -> list[int]       # для POST /api/requests с lines
    def update(self, ctx, request_id: int, line_id: int, patch: dict) -> dict  # {line}; patch: qty?, needs_supply?, note?
    def delete(self, ctx, request_id: int, line_id: int) -> dict               # {ok: True}
    def apply_supply_quotes_in_tx(self, conn, request_id: int, message_id: int, quotes: list[dict]) -> int
    def summary(self, conn, request_ids: list[int]) -> dict[int, dict]          # {line_count, lines_need_supply}
```

Правило цены (сервер, по `item_id`/`warehouse_id` из БД компании):
- имя/артикул/бренд/единица — из `items` по тому же правилу, что использует существующий `generate_article_offer` / `_parse_draft_offer_lines` для КП;
- `warehouse_id` задан (СМ ТЕХНО): строка `item_warehouse_balances` обязана существовать (иначе 422 «Склад позиции не найден»), `stock_qty_snapshot = quantity`, цена = `price`, если `price > 0` и склад включён в клиентский прайс (`warehouse_client_price`), → `price_source='warehouse'`, иначе `NULL`/`'none'`;
- `warehouse_id` не задан: цена = `items.price` если > 0 → `'catalog'`, иначе `'none'`; `stock_qty_snapshot = NULL` у SIRNICE (catalog_only), у СМ ТЕХНО — суммарный остаток `stock_balances` если есть, иначе `NULL`;
- НДС: значение приводится к «с НДС» тем же правилом, что у `generate_article_offer`; новая арифметика не вводится;
- `manual`: `sale_price_vat=NULL`, `price_source='none'`, `needs_supply` по умолчанию `True`.

Права: чтение — `RequestBoard.require_request` (видимость как у заявки; supplier — только если `request_was_sent`); запись — то же право, что запись в заявку (`_can_write`: создатель или admin), заявка не в архиве (409 «Заявка в архиве.»), observer → 403. Лимиты: ≤100 строк за вызов, ≤300 на заявку → 422 «Слишком много позиций в заявке». Ключ: `[A-Za-z0-9_-]{8,128}`; повтор с тем же ключом и тем же хэшем тела → тот же ответ; другой хэш → 409 «Эта отправка уже добавила другие позиции.»
События `request_events`: `lines_added` (тело «N»), `line_changed`/`line_removed` (тело ««название»»; см. «F1 (готов)»); `customer_requests.updated_at` обновляется.

### B2. API позиций и заявок (`stock_sync_api.py` / роутер заявок)

- `GET /api/requests/{id}/lines` → `{lines: RequestLine[], can_edit: bool}` (в `OBSERVER_READ_ROUTES`; supplier допускается).
- `POST /api/requests/{id}/lines` `{operation_key: str, lines: RequestLineInput[]}` → `{lines: RequestLine[], added_ids: int[]}`.
- `PATCH /api/requests/{id}/lines/{line_id}` `{qty?: float, needs_supply?: bool, note?: str}` → `{line: RequestLine}`. Supplier → 403.
- `DELETE /api/requests/{id}/lines/{line_id}` → `{ok: true}`.
- `POST /api/requests` — `CreateRequest` дополнительно `lines?: RequestLineInput[]` (тот же `operation_key`, одна транзакция; при `lines` и пустом `title` заголовок = «Позиции: N шт.»).
- `RequestRecord` (список и деталь) дополнительно: `line_count: int`, `lines_need_supply: int`, `offer_count: int`, `latest_offer: {id: int, number: str, status: str, sent_at: str|None} | None` (supplier: `offer_count=0`, `latest_offer=None`).

```ts
type RequestLine = {
  id: number; position: number; source: 'stock'|'catalog'|'price'|'valuation'|'manual';
  item_id: number|null; article: string; name: string; brand: string; unit_name: string;
  qty: number; warehouse_id: number|null; warehouse_name: string; stock_qty_snapshot: number|null;
  sale_price_vat: number|null; price_source: 'warehouse'|'catalog'|'none'|null;  // null только для supplier
  needs_supply: boolean; note: string;
  supply_purchase_price_vat: number|null; supply_delivery_time: string; supply_note: string;
  created_at: string; updated_at: string;
};
```

### B3. Ответ снабжения с ценами по строкам (`stock_sync_web/request_supply.py`)

- `POST /api/supply/{id}/answer` (multipart) — дополнительно необязательное поле `line_quotes`: JSON-строка `[{line_id: int, purchase_price_vat: number|null, delivery_time: str (≤120), note: str (≤500)}]`. Допустимы только строки этой заявки с `needs_supply=1` (иначе 422 «Позиция не запрошена у снабжения»). Цена ≥ 0, конечная.
- `line_id: null` (одна запись, только если у заявки 0 позиций) → в той же транзакции создаётся позиция `source='manual'`, `name` = заголовок заявки (или «Позиция по заявке»), `qty=1`, `needs_supply=1`, `sale_price_vat=NULL`, `price_source='none'`, поля `supply_*` из цитаты, событие `lines_added`. При наличии позиций `line_id: null` → 422 «Укажите цену по позициям».
- Пустота: ответ валиден, если есть текст, или файл, или хотя бы одна цитата с непустым полем. Иначе прежняя ошибка «Добавьте текст ответа или файл».
- Запись цитат — `RequestLines.apply_supply_quotes_in_tx` в той же транзакции, что вставка сообщения; идемпотентность прежняя (`operation_key`); при повторе с тем же ключом цитаты не применяются второй раз.
- `body` в сообщении сохраняется как есть; если текста нет, а цитаты есть, `body` = «Цены по позициям» (чтобы лента и непрочитанные работали).

### B4. КП из заявки (`stock_sync_web/service.py`, `database.py`, `stock_sync_api.py`)

- `POST /api/commercial-offers/from-draft` — тело дополнительно `requestId?: int`, `operationKey?: str` (обяз., если есть `requestId`; формат как выше).
  - Идемпотентность: под `storage_operation_lock` сначала поиск `commercial_offer_operations(actor, key)`; найдено и хэш тела совпадает → вернуть существующее КП (200, тот же JSON); хэш другой → 409 «Эта отправка уже сохранила другое КП.»; иначе создать КП и вставить операцию **в той же транзакции**, что и `create_commercial_offer`.
  - С `requestId`: заявка ищется в БД выбранной компании (нет/не видна → 404); писать в неё может actor (иначе 403); не в архиве (409 «Заявка в архиве.»); `client_id` есть (409 «Привяжите клиента к заявке.»); `clientSource == 'local' && clientId == request.client_id` (иначе 409 «Клиент КП должен совпадать с клиентом заявки.»). В той же транзакции: `request_offers`, событие заявки `offer_created` (тело — номер КП), `customer_requests.updated_at`; если у заявки есть `request_deals` и у сделки `offer_id IS NULL` и клиент совпадает → `crm_deals.offer_id = offer.id` + `crm_deal_activity`.
  - Валидация строк — прежняя (`_parse_draft_offer_lines`); для КП из заявки дополнительно каждая строка с `priceVat` не `null` (422 «Укажите клиентскую цену в каждой строке»).
- `mark-sent` связанного КП → событие заявки `offer_sent` (тело — номер КП). Никакой отправки.
- Сериализатор КП (`_serialize_commercial_offer`) дополнительно: `requestId: int|null`, `requestNumber: str|null` — и в списке, и в деталях.
- `GET /api/requests/{id}/offers` → `{offers: RequestOffer[], can_create: bool, create_blocker: 'no_client'|'archived'|'read_only'|null}`; supplier → 403; observer — разрешено (в `OBSERVER_READ_ROUTES`).
  ```ts
  type RequestOffer = { id: number; number: string; status: string; sent_at: string|null; total_amount: number;
                        line_count: number; created_at: string; created_by_name: string; can_open: boolean };
  ```
  `can_open` = `get_commercial_offer_for_user` не бросил бы (правило видимости КП не меняется).
- Удаление КП admin'ом каскадом убирает связь; событие `offer_created` в истории остаётся.

### F1. Выбранные позиции — `sm-techno-web/lib/request-picks.ts` + `components/requests/request-picks-sheet.tsx`

```ts
export type RequestPick = {
  key: string;                // `${itemId}:${warehouseId ?? 'no-warehouse'}` или `manual:${uuid}`
  source: 'stock'|'catalog'|'price'|'valuation';
  itemId: number; warehouseId: number|null; warehouseName: string;
  article: string; name: string; brand: string;
  qty: number;
  priceVat: number|null;      // только для показа; сервер пересчитает
  stockQty: number|null;      // только для показа
};
export function picksStorageKey(companyId: string, userId: number): string; // `sm-techno-request-picks:${companyId}:${userId}`
export function loadPicks(companyId: string, userId: number): RequestPick[];
export function savePicks(companyId: string, userId: number, picks: RequestPick[]): void;
export function addPick(list: RequestPick[], pick: RequestPick): RequestPick[];   // тот же key → qty суммируется
export function usePicks(companyId: string, userId: number): { picks, add, update, remove, clear }; // синхронизация между вкладками через storage event
```
`<RequestPicksButton />` — кнопка «В заявку · N», открывает `<RequestPicksSheet />` (на `CrmSheet`): позиции (кол-во, удалить, предупреждения: нет цены → «Цены нет — уйдёт в снабжение»; кол-во > остатка → «Больше остатка на момент выбора»), подпись «Наличие не резервируется и подтверждается отдельно», выбор клиента (как `ClientPicker` в `request-create-sheet.tsx`), выбор «Новая заявка» / открытая заявка клиента с `can_write` (`GET /api/requests?client_id=` через `requestsApi`), кнопка «Добавить в заявку». Ключ операции создаётся при открытии отправки и переиспользуется при повторе. Успех → `clear()` и переход на `/requests?request={id}` (с `withCompanyNavigation`).

Точки входа «В заявку»: `components/stock-page.tsx` (вместо «Добавить в КП»), `app/work-with-price/page.tsx` (действие строки; у SIRNICE страница называется «Каталог товаров»; права страницы не меняются), `components/stock/stock-valuation-panel.tsx` (найденный вариант, `qty = requestedQty`). Наблюдателю и снабженцу кнопки не показываются.

### F2. Карточка заявки — `components/requests/request-lines.tsx`, `request-offers.tsx`, `request-detail.tsx`

- `<RequestLinesPanel requestId companyId canEdit role />` — позиции: название, артикул/бренд, кол-во (правка), склад, «Остаток на момент добавления», цена с НДС и источник («Склад: …» / «Прайс» / «Нет цены»), переключатель «Нужна цена/условия», закупочная цена и срок от снабжения подписью «Закупка (снабжение)», удаление. Пусто → «Позиций нет. Добавьте их на «Остатках» кнопкой «В заявку»». Supplier видит только свои строки без продажных цен.
- `<RequestOffersPanel requestId companyId />` — список КП заявки (номер, `Создано`/`Отправлено`, сумма, дата, автор, ссылка при `can_open`), кнопка «Создать КП» по `can_create`; при `create_blocker='no_client'` открывает привязку клиента. Не рендерится у supplier.
- `managerPrimaryAction` — новый вид `offer` («Создать КП»): после ответа снабжения, если клиент есть и `offer_count == 0`, и до передачи, если `line_count > 0 && lines_need_supply == 0`. Иначе прежнее поведение; «Создать сделку» остаётся доступной.
- Лист передачи в снабжение показывает «Уйдут в снабжение: N из M позиций» при наличии позиций.
- Подписи событий `lines_added`, `line_changed`, `line_removed`, `offer_created`, `offer_sent` — в существующем словаре `labels`.
- Ответ снабженца (десктоп `request-chat.tsx` Composer в режиме ответа и мобильный `mobile-request-chat.tsx`) — блок `<SupplyLineQuotes lines onChange />`: по каждой отмеченной строке «Закупочная цена с НДС», «Срок», «Примечание»; у заявки без позиций — одна строка «Цена по заявке (закупка, с НДС)» + «Срок» (`line_id: null`); отправляется полем `line_quotes`.

### F3. Редактор и журнал КП — `app/commercial-offers/new/*`, `app/commercial-offers/page.tsx`, `[id]/page.tsx`

- `/commercial-offers/new` у СМ ТЕХНО получает режим «Каталог и ручные строки» (по умолчанию) и прежний «Из Excel». Каталог СМ ТЕХНО добавляет строку «товар+склад» с ценой склада.
- `?request=ID`: загрузка заявки, позиций и последнего ответа снабжения через `requestsApi`; клиент заблокирован; строки из позиций (`priceVat = sale_price_vat` или пусто); подпись закупочной цены; блок «Ответ снабжения» с текстом как есть; чекбокс «Клиентские цены проверены»; «Сохранить КП» неактивна без цен/чекбокса; ключ операции стабилен в пределах формы (`useRef`), кнопка блокируется на время запроса; ошибка сети сохраняет форму. После сохранения → карточка КП с сообщением «КП сохранено в журнале. Клиенту не отправлено.» и ссылкой «Вернуться к заявке».
- Журнал: колонка «Заявка» (`requestNumber` ссылкой на `/requests?request={requestId}` через `withCompanyNavigation`; пусто → «—»). На телефоне — строкой в карточке записи.
- Карточка КП: «Заявка {requestNumber}» ссылкой.
- `lib/types.ts`: `CommercialOffer` + `requestId: number|null; requestNumber: string|null`. `lib/api.ts`: `createCommercialOfferFromDraft(payload & {requestId?, operationKey?})`.

## Швы для тестов

- Backend pytest: `tests/auth/test_request_lines.py` (B0–B3), `tests/auth/test_request_offers.py` (B4), параметризация СМ ТЕХНО / SIRNICE по образцу `tests/auth/test_request_deals.py`; существующие `tests/test_commercial_offers.py`, `tests/auth/test_company_catalog_offer.py`, `tests/auth/test_request_*.py` остаются зелёными.
- Frontend vitest: `tests/crm/request-picks.test.ts(x)`, `tests/crm/request-lines.test.tsx`, `tests/crm/request-offers.test.tsx`, `tests/crm/offer-editor-request.test.tsx` — по образцу моков `tests/settings/request-access-loss.test.tsx`.
- E2E: `tests/e2e/request-picks.spec.ts` (прайс → заявка → КП без снабжения), `tests/e2e/request-offer.spec.ts` (снабжение отвечает ценой/текстом → КП из заявки → журнал ↔ заявка), обе компании, `chromium-390` и `chromium-1600`; seed в `tests/support/run_auth_backend.py`.

## Что построили законченные таски

(дополняется после каждого таска)

### Таск 01 (готов)
- Миграция `2026-12-05-request-offers-v1` → `request_lines.migrate` / `migration_present`; создаёт все таблицы B0 (в т.ч. `request_offers`, `commercial_offer_operations`).
- `stock_sync_web/request_lines.py`: `RequestLines(db, board)` — методы **без `ctx`** (контекст в `board`): `list(request_id)`, `add(request_id, lines, operation_key)`, `add_in_tx(conn, request_id, lines, operation_key)`, `update(request_id, line_id, patch)`, `delete(request_id, line_id)`, `apply_supply_quotes_in_tx(conn, request_id, message_id, quotes)`, `summary(conn, ids)`, `quotes_match(...)`; модели `RequestLineInput`, `AddLines`, `LinePatch`, `SupplyLineQuote`; `create_request_lines_router`.
- `RequestBoard.request_extras(conn, ids)` → `{line_count, lines_need_supply, offer_count=0, latest_offer=None}` — **здесь таск 02 заполняет offer_count/latest_offer**; `RequestBoard.full_record(conn, row)` — для списка, детали и ответов мутаций.
- Маршруты `GET/POST /api/requests/{id}/lines`, `PATCH/DELETE /api/requests/{id}/lines/{line_id}` (GET в `OBSERVER_READ_ROUTES`); `CreateRequest.lines`; `POST /api/supply/{id}/answer` принимает `line_quotes`.
- Правила: товар только `is_local=1`, склад активный (как `lookup_stock_articles`); 422 «Товар позиции не найден»; цены копируются без пересчёта НДС (как `generate_article_offer`); лишние поля строки (цена от клиента) игнорируются.

### Таск 04 (готов)
- `lib/api.ts`: `CreateCommercialOfferPayload` + `requestId?: number; operationKey?: string` (ключ уходит только вместе с `requestId`). `lib/types.ts`: `CommercialOffer.requestId/requestNumber: number|string|null`; `CommercialOfferDraftLine.itemId: number|null`.
- `app/commercial-offers/new/offer-request.ts`: `useOfferRequest(requestId, companyId)` → idle|loading|error|ready `{request, lines, answer, answerFailed}`; типы `OfferRequestLine`, `OfferRequest`.
- Маршруты: `/commercial-offers/new?request=ID`; после сохранения `/commercial-offers/{id}?saved=1` показывает «КП сохранено в журнале. Клиенту не отправлено.»
- СМ ТЕХНО по умолчанию — режим «Каталог и ручные строки»; строки каталога по `catalogRowKey` (товар+склад).

### Таск 02 (готов)
- `from-draft` + `requestId?`, `operationKey?` (обяз. с requestId, иначе 422); ошибки по B4. Сериализатор КП + `requestId`, `requestNumber`. `GET /api/requests/{id}/offers` (id DESC; supplier 403; observer читает). `RequestRecord.offer_count/latest_offer` (latest = max id). События `offer_created`, `offer_sent`.
- Python: `request_offers.RequestOfferLink(board, request_id, client_source, client_id).check/link_in_tx`, `offer_summary`, `record_offer_sent_in_tx`, `create_request_offers_router`; `WebDatabase.create_commercial_offer(..., after_insert=None)`; `create_commercial_offer_from_draft(..., operation_key=None, request_link=None)`.

### Таск 03 (готов)
- `lib/request-picks.ts`: `RequestPick`, `picksStorageKey`, `pickKey`, `loadPicks`, `savePicks`, `addPick`, `newOperationKey`, `usePicks`. `components/requests/request-picks-sheet.tsx`: `RequestPicksButton`, `RequestPicksSheet`, `useRequestPickActions()`. `request-lines-api.ts`: типы `RequestLine`, `RequestOffer`… `RequestLinesPanel`, `RequestOffersPanel`, `SupplyLineQuotes`, `buildLineQuotes`. `managerPrimaryAction` вид `offer`. `StockValuationPanel` проп `onPick`.

### F1 (готов)
- `GET /api/requests/{id}/lines` → дополнительно `line_count: int` (все позиции заявки, в т.ч. для снабженца со скрытым фильтром). Тела событий: `lines_added` = "N", `line_changed`/`line_removed` = "«name»", `offer_created`/`offer_sent` = номер КП.
