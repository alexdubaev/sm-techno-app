# Границы и правила проекта

Каждый исполнитель и ревьюер читает этот файл первым, затем `notes.md` (карта кода с точными именами) и свой таск.

## Правила проекта (не пересматривать)

- Worktree `D:\codex\sm-techno-app\.claude\worktrees\crm-action-queue-tz-2d4107`, ветка `claude/crm-action-queue-tz-2d4107`. Не трогать основной checkout `D:\codex\sm-techno-app` (кроме чтения `.venv`), чужие worktree и ветки, рабочую БД `stock_sync.db`, `storage/`, настройки 1С, Telegram. Без push, PR, merge, деплоя. Тесты — на временных БД/storage и синтетическом Fernet-ключе. Ничего не отправлять клиентам.
- Не ломать остатки, резервы, счета, заказы, склады, импорт Excel. Новый код **не пишет** в `stock_balances`, `item_warehouse_balances`, `order_reservations`, `orders`, 1С. Закупочная цена (`supply_purchase_price_vat`) никогда не становится продажной.
- Клиент в выдаче и снапшотах — только `document_name`/`full_name` (`COALESCE(document_name, full_name, name)` — `name` лишь как аварийный fallback для старых пустых данных); у КП — `client_name_snapshot`.
- Схема — только миграция `2026-12-06-offer-actions-v1` (B0): ALTER ADD COLUMN, новые таблицы, индексы. Существующие таблицы не пересобирать, CHECK не менять, `request_notification_events` не трогать, новых видов уведомлений нет.
- Время: наивная UTC-строка (`utc_now()`) у КП/согласий/закрытий/событий; `crm_reminders.due_at` — UTC с `Z` (`canonical_utc_instant`). Фронт разбирает серверные даты только `parseServerDate` (`components/requests/request-status.ts`); ввод даты-времени — `moscowInputToUtc` (`components/crm/mobile/mobile-crm-utils.ts`); показ — Europe/Moscow.
- Подписи статусов снабжения — только `request-status.ts` (ADR 0009). Подписи стадий КП и групп очереди — только новый `components/offers/offer-status.ts` (F0). Копий подписей в экранах не заводить.
- Запросы к `/api/requests*` — через `requestsApi` (`components/requests/request-api.ts`). Имена URL-параметров `/requests` и `/supply` не переименовывать (ADR 0012). Ссылки на SIRNICE — через `withCompanyNavigation`/`withCompanyContext` (`lib/company-context.ts`). Возврат в карточку клиента — по правилу `clientPath` (СМ ТЕХНО `/crm?documents=ID&section=overview`, SIRNICE `/crm?client=ID`).
- Новый GET-маршрут, который должен видеть наблюдатель, добавляется в `OBSERVER_READ_ROUTES` (`stock_sync_web/observer_access.py`). Новые CRM-маршруты — на `_get_company_context`/`_get_current_user` (supplier → 403 автоматически).
- Новых npm/pip-зависимостей нет. Обе темы («Стекло», «Классическая») рабочие. Ширина 390 px — первый класс. Без горизонтальной прокрутки страницы на 390.
- `AGENTS.md`, `CONTEXT.md`, `sm-techno-web/AGENTS.md` не менять. После `next dev`/`next build`: `git checkout -- sm-techno-web/AGENTS.md sm-techno-web/next-env.d.ts`.
- Слово «Подборка» занято (фильтры `/requests`). «Требуют внимания» — прежняя лента заявок; новая очередь — «Требует действия». «Перезвон» — напоминание CRM с `offer_id`.
- Договорились (из PROGRESS.md, дословно):
  - В «Стекле» у кнопок, вкладок и списков общий радиус 12 px, один компонент экранных таблиц, широкая таблица прокручивается внутри блока. Оформление меняется централизованно.
  - Темы переключаются на устройстве, стекло по умолчанию. В новом оформлении используются существующие данные, маршруты и права.
  - На /dashboard компактный toolbar, уменьшенный chart и manager list, fullscreen по plot/expand. AppShell/sidebar/navigation сохраняется.
  - Импорт/история только в общем обзоре, backend учёта и банковский парсер не менялись. Заголовок «Обзор компании» и подпись о DeepSeek не возвращать.
  - AGENTS.md принадлежит владельцу и не меняется. Дополнительных tests/review сверх обязательных не добавлять, обязательные release guards сохраняются.
  - У СМ ТЕХНО и SIRNICE одинаковый интерфейс и разные данные. Доски, переписка, файлы и непрочитанные работают без Telegram. Сделка и передача в снабжение — отдельные действия.
  - Для создания заявки достаточно клиента или имени контакта. Передача в снабжение допускает пустой комментарий и отсутствие вложений. Этапы доски настраиваемые.
  - «Заказы» в CRM — это разделы «Заявки» и «Снабжение», не заказы 1С. Ориентиры — amoCRM, Bitrix24, Pipedrive (Q4).
  - Телефон: старт — список по срочности с переключателем «Список / Доска». Десктоп: доска этапов с компактным поиском и чипами (Q1).
  - «Мои» по умолчанию у менеджера, у admin и наблюдателя «Все», выбор запоминается на устройстве (Q2).
  - Для заявок и снабжения можно менять backend, API и схему: «Q3 можно трогать и изменять все что потребуется».
  - Нумерация: «старые документы и CMT/SRN не перенумеровывать» (2026-12-06). Новые КП, сохранённые в одну секунду, получают суффикс `-2`, `-3`.
  - КП: «Один существующий журнал КП, не дубль»; «сохранение КП не означает отправку клиенту»; «Не вводи автоматическую отправку клиентам»; «не путай закупочную и продажную цену»; «не обещай наличие автоматически и не списывай остаток» (бриф 2026-12-05).

## Команды проверки

- Python: `D:/codex/sm-techno-app/.venv/Scripts/python.exe` (своего `.venv` в worktree нет), запуск из корня worktree.
- Backend, файл: `D:/codex/sm-techno-app/.venv/Scripts/python.exe -m pytest tests/auth/test_offer_actions.py -q --strict-markers`.
- Backend, проверка таска: `... -m pytest tests/auth -q --strict-markers` и `... -m pytest tests/test_commercial_offers.py tests/test_crm_reminders_api.py tests/test_web_migration_registry.py -q --strict-markers`.
- Frontend (из `sm-techno-web`, `node_modules` уже установлены): файл `npx vitest run --config vitest.auth.config.ts tests/crm/<файл>`; таск — `npx vitest run --config vitest.auth.config.ts tests/crm tests/settings`, `npm run lint:ci`, `npx tsc --noEmit --incremental false`; таски с новыми страницами — ещё `npm run build` (после — откат `sm-techno-web/AGENTS.md`, `next-env.d.ts`).
- E2E (PowerShell, из `sm-techno-web`, порты 18000/13000 свободны): `$env:SM_TECHNO_TEST_PYTHON='D:\codex\sm-techno-app\.venv\Scripts\python.exe'; npm run test:auth:e2e -- --project=chromium-390 --project=chromium-1280 tests/e2e/<spec>`.
- Коммиты делает оркестратор, не исполнитель.

## Границы, решённые в спецификации

JSON `/api/commercial-offers*` — camelCase (как сейчас). JSON `/api/crm/action-queue` и `/api/crm/offer-funnel` — snake_case (как `/api/requests`). Роль менеджера в backend — `user`.

### B0. Миграция `2026-12-06-offer-actions-v1` — модуль `stock_sync_web/offer_actions.py` (`migrate(conn)`, `migration_present(conn)`)

```sql
-- ALTER (каждый под проверкой PRAGMA table_info):
ALTER TABLE commercial_offers ADD COLUMN first_sent_at TEXT;             -- наивная UTC, пишется один раз
ALTER TABLE commercial_offers ADD COLUMN first_sent_by_user_id INTEGER;
ALTER TABLE commercial_offers ADD COLUMN first_sent_source TEXT;         -- 'mark' | 'legacy' | NULL
ALTER TABLE crm_reminders ADD COLUMN offer_id INTEGER REFERENCES commercial_offers(id) ON DELETE SET NULL;
ALTER TABLE crm_reminders ADD COLUMN result TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS crm_reminders_one_active_per_offer
  ON crm_reminders(offer_id) WHERE offer_id IS NOT NULL AND status = 'active';
CREATE INDEX IF NOT EXISTS crm_reminders_offer_idx ON crm_reminders(offer_id);

CREATE TABLE IF NOT EXISTS commercial_offer_closures (
  offer_id INTEGER PRIMARY KEY REFERENCES commercial_offers(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('price','deadline','no_part','no_answer','not_fit')),
  note TEXT NOT NULL DEFAULT '',
  closed_by_user_id INTEGER, closed_by_name TEXT NOT NULL DEFAULT '',
  closed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS commercial_offer_acceptances (
  id INTEGER PRIMARY KEY,
  offer_id INTEGER NOT NULL REFERENCES commercial_offers(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  note TEXT NOT NULL DEFAULT '',
  actor_user_id INTEGER NOT NULL, actor_name TEXT NOT NULL DEFAULT '',
  operation_key TEXT NOT NULL, payload_hash TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  revoked_at TEXT, revoked_by_user_id INTEGER,
  UNIQUE(actor_user_id, operation_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS commercial_offer_acceptances_one_active
  ON commercial_offer_acceptances(offer_id) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS commercial_offer_acceptance_lines (
  acceptance_id INTEGER NOT NULL REFERENCES commercial_offer_acceptances(id) ON DELETE CASCADE,
  offer_line_id INTEGER NOT NULL,
  row_no INTEGER NOT NULL, item_id INTEGER, article TEXT NOT NULL DEFAULT '', name TEXT NOT NULL,
  qty_offered REAL NOT NULL, qty_accepted REAL NOT NULL CHECK (qty_accepted > 0),
  price_vat REAL, warehouse_id INTEGER, warehouse_name TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (acceptance_id, offer_line_id)
);
```
Заполнение `first_sent_*` для строк с `sent_at IS NOT NULL AND first_sent_at IS NULL`: `MIN(request_events.created_at)` по `kind='offer_sent'` через `request_offers` (источник `mark`), иначе `sent_at` (источник `legacy`). Если `request_events`/`request_offers` в БД ещё нет — только `legacy`. Миграция стоит после `2026-12-05-request-offers-v1`. `migration_present` = все колонки и таблицы на месте.

### B1. Действия по КП — `stock_sync_web/offer_actions.py`

Владеет: первой отправкой, перезвонами по КП, закрытием, стадией КП. Скрывает SQL.

```python
OfferStage = Literal['draft','sent','accepted','closed']
CLOSE_REASONS = ('price','deadline','no_part','no_answer','not_fit')

def offer_stage(row) -> OfferStage            # closed > accepted (активное согласие) > sent (first_sent_at или sent_at) > draft
def record_first_send_in_tx(conn, offer_id, actor_id) -> bool   # вызывается из mark_commercial_offer_sent; True если записал впервые
class OfferActions:
    def __init__(self, service): ...           # WebStockSyncService компании
    def schedule_callback(self, actor, offer_id, due_at: str, assignee_id: int|None, operation_key: str) -> dict
    def complete_callback(self, actor, offer_id, result: str, expected_updated_at: str) -> dict
    def close(self, actor, offer_id, reason: str, note: str) -> dict
    def reopen(self, actor, offer_id) -> dict
    def callback_for(self, conn, offer_ids: list[int]) -> dict[int, dict]   # активные перезвоны
```
Правила:
- Доступ к КП — `get_commercial_offer_for_user` (чтение) и «писать может автор КП или admin» (в тенанте ещё `_require_record_client`). Нет доступа → 404 «КП не найдено»; есть чтение, нет записи → 403.
- `schedule_callback`: `due_at` — ISO с зоной (`canonical_utc_instant`, иначе 422); КП закрыт → 409 «КП закрыто»; клиент CRM КП (`crm_client_id` или `_navigation_crm_client_id`) обязателен → иначе 409 «У КП нет клиента CRM — перезвон привязать не к кому.»; исполнитель: не-admin — всегда сам actor; admin — `assignee_id` (активный пользователь компании роли user/admin) или автор КП. Транзакция `IMMEDIATE`: есть активный перезвон по КП → обновить `due_at`/`owner_user_id` (если изменились: строка в `crm_reminder_history`, `updated_at`), иначе INSERT в `crm_reminders` (`owner_user_id`=исполнитель, `crm_client_id`, `offer_id`, `status='active'`). `IntegrityError` по индексу → перечитать и вернуть существующий. Ответ `{callback}`.
- `complete_callback`: `result` 1..500 обязателен (422 «Опишите результат»); активного нет → 409 «Активного перезвона нет»; `expected_updated_at` не совпал → 409 «Перезвон изменён, обновите страницу»; кто может: исполнитель, автор КП, admin. Ставит `status='completed'`, `completed_at`, `result`.
- `close`: причина из `CLOSE_REASONS` (422 «Выберите причину»), `note` ≤ 500; уже закрыт той же причиной → вернуть текущее; другой → 409 «КП уже закрыто»; в той же транзакции активный перезвон КП → `cancelled`. `reopen`: автор или admin; удаляет строку закрытия.
- Никакой записи в Telegram/уведомления, остатки, 1С.

```ts
type OfferCallback = { id: number; dueAt: string /* Z */; assigneeId: number; assigneeName: string;
                       status: 'active'|'completed'|'cancelled'; result: string; updatedAt: string; history: {oldDueAt: string; newDueAt: string; createdAt: string}[] };
type OfferClosure = { reason: 'price'|'deadline'|'no_part'|'no_answer'|'not_fit'; note: string; closedAt: string; closedByName: string };
```

### B2. API действий по КП (`stock_sync_api.py`)

- `POST /api/commercial-offers/{id}/callback` `{dueAt, assigneeId?, operationKey}` → `{callback: OfferCallback}`.
- `POST /api/commercial-offers/{id}/callback/complete` `{result, expectedUpdatedAt}` → `{callback}`.
- `POST /api/commercial-offers/{id}/close` `{reason, note?}` → `{offer}`; `POST /api/commercial-offers/{id}/reopen` → `{offer}`.
- `POST /api/commercial-offers/{id}/mark-sent` — прежний контракт; дополнительно `record_first_send_in_tx` в той же транзакции; событие заявки и активность сделки — только при первой отправке (как сейчас для заявки, теперь и для сделки).
- Сериализатор КП (`_serialize_commercial_offer`, список и деталь) дополнительно: `stage: OfferStage`, `firstSentAt: string|null`, `closure: OfferClosure|null`, `callback: OfferCallback|null` (активный), `acceptedAt: string|null`, `canWrite: boolean`. Прежние поля без изменений.

### B3. Очередь — `stock_sync_web/action_queue.py` + `GET /api/crm/action-queue`

Параметры: `bucket?` (одна группа), `responsible_id?` (только admin/observer; менеджеру игнорируется), `only_stuck?` (`1` = просроченные и без шага). В `OBSERVER_READ_ROUTES`.

```ts
type ActionBucket = 'answer_no_offer'|'offer_not_sent'|'contact_due'|'accepted_no_invoice';
type ActionItem = {
  key: string;                         // 'request:12' | 'offer:34'
  bucket: ActionBucket;
  request: { id: number; number: string } | null;
  offer: { id: number; number: string; total_amount: number; stage: 'draft'|'sent'|'accepted'; first_sent_at: string|null } | null;
  client: { id: number|null; name: string; source: 'local'|'onec'|'manual' };
  responsible: { user_id: number|null; name: string };
  due_at: string | null;               // срок перезвона (Z); null = не назначен
  overdue: boolean;                    // due_at < now
  urgent: boolean;                     // contact_due: нет даты, просрочено или сегодня; другие группы: true
  since: string;                       // наивная UTC: первый ответ снабжения | создание КП | first_sent_at | accepted_at
  callback: OfferCallback | null;      // snake_case-ключи не используются внутри callback: тот же объект, что B1
  primary_action: 'create_offer'|'mark_sent'|'schedule_callback'|'callback'|'check_invoice';
  can_write: boolean;
};
type ActionQueue = { items: ActionItem[]; counts: Record<ActionBucket, number> & { contact_due_urgent: number }; stuck_count: number;
                     responsibles: { user_id: number; name: string }[]; can_filter_responsible: boolean; generated_at: string };
```
Правила: КП — из `list_commercial_offers_for_user` (видимость не дублируется); заявки — через `RequestBoard` в том же контексте (видимость списка заявок; для менеджера — только свои, `mine`). `answer_no_offer` = `supply_status='answered'`, не в архиве, `offer_count=0`. `offer_not_sent` = стадия `draft`. `contact_due` = стадия `sent` (с перезвоном любой даты или без него); поле `urgent` = нет перезвона, или `due_at` ≤ конец текущих суток Europe/Moscow; `counts.contact_due_urgent` — число срочных. `accepted_no_invoice` = стадия `accepted`. Закрытые КП не попадают никуда. Порядок в группе: просроченные (по сроку), без даты (по `since`), срок сегодня, будущие (по сроку); прочие группы — по `since`. `only_stuck=1`: просроченные перезвоны, `answer_no_offer`, `offer_not_sent`, `contact_due` без даты. Предел — 200 карточек на группу; `counts` — полные. Ответственный: заявка — создатель; КП — исполнитель активного перезвона, иначе автор КП (`created_by_name`). `can_write` — по правилу записи КП/заявки; у наблюдателя `false`.

### B4. Согласие, проверка, оплата — `stock_sync_web/offer_acceptance.py`, `stock_sync_web/offer_payments.py`

```python
class OfferAcceptance:
    def get(self, actor, offer_id) -> dict           # {acceptance|null, check|null, payment}
    def accept(self, actor, offer_id, lines: list[{'lineId': int, 'qty': float}], note: str, operation_key: str) -> dict
    def revoke(self, actor, offer_id, acceptance_id: int) -> dict
    def invoice_check(self, actor, offer_id) -> dict
class PaymentSource(Protocol):
    name: str
    def status(self, conn, offer_id: int, acceptance: dict) -> dict   # см. PaymentStatus
def payment_sources() -> dict[str, PaymentSource]   # реестр по company_id; в рабочем коде пуст
def register_payment_source(company_id: str, source: PaymentSource) -> None   # только для тестов
```
- `POST /api/commercial-offers/{id}/acceptance` `{operationKey, lines:[{lineId, qty}], note?}` → `{acceptance, check, payment}`. Только стадия `sent` (иначе 409 «Сначала отметьте отправку» / «КП закрыто»); строки только этого КП (422 «Строка не из этого КП»), `0 < qty ≤ qty строки` (422 «Количество больше, чем в КП»), хотя бы одна (422 «Отметьте хотя бы одну строку»). Ключ `[A-Za-z0-9_-]{8,128}`; тот же ключ и хэш → то же согласие; тот же ключ, другое тело → 409 «Эта отправка уже записала другое согласие.»; активное уже есть (другой ключ) → 409 «Согласие уже записано — отмените его, чтобы записать новое». Снимок строки: `row_no, item_id, article, name, qty, price_vat, warehouse_id, warehouse_name_snapshot`. Если КП связан с заявкой — событие заявки `offer_accepted` (тело — номер КП) в той же транзакции. Пишет автор КП или admin.
- `POST /api/commercial-offers/{id}/acceptance/revoke` `{acceptanceId}` → `{acceptance: null, check: null, payment}`; автор согласия, автор КП или admin.
- `GET /api/commercial-offers/{id}/acceptance` → то же; в `OBSERVER_READ_ROUTES`.

```ts
type OfferAcceptance = { id: number; acceptedAt: string; actorName: string; note: string; lineCount: number; offerLineCount: number;
  lines: { offerLineId: number; rowNo: number; article: string; name: string; qtyOffered: number; qtyAccepted: number; priceVat: number|null; warehouseId: number|null; warehouseName: string }[];
  totalAccepted: number };
type InvoiceCheck = { generatedAt: string; lines: {
  offerLineId: number; name: string; qtyAccepted: number; agreedPriceVat: number|null; warehouseId: number|null; warehouseName: string;
  currentPriceVat: number|null; warehouseQty: number|null; appReservedQty: number|null; totalStockQty: number|null;
  confirmed: 'supply_answer'|'needs_check'; supplyDeliveryTime: string;
  source: string; sourceUpdatedAt: string|null;           // «Импорт остатков» / «Каталог (SIRNICE, остатков по складам нет)»
  flags: ('price_changed'|'warehouse_missing'|'qty_short'|'no_data')[] }[] };
type PaymentStatus = { state: 'unverified'|'expected'|'partial'|'reconciled'; source: string|null; reason: string;
  expectedAmount: number|null; paidAmount: number|null; unmatchedReceipts: { amount: number; date: string; purpose: string }[] };
```
- `invoice_check` только читает: `item_warehouse_balances` (цена `price`, `quantity`, `updated_at`) по `item_id`+`warehouse_id`; сумма `quantity` по всем складам товара; активные `order_reservations` (резерв приложения); ответ снабжения по строке заявки (`request_lines.supply_delivery_time`), если КП из заявки и строка сопоставима по `item_id`. `price_changed` — текущая цена ≠ согласованной; `warehouse_missing` — склад не найден/неактивен или строки баланса нет; `qty_short` — `warehouseQty − appReservedQty < qtyAccepted`; `no_data` — товара нет (`item_id` пуст) или у компании нет складских остатков. Подтверждённая доступность: `supply_answer`, если есть ответ снабжения со сроком, иначе `needs_check`.
- Оплата: без зарегистрированного источника → `{state:'unverified', source:<рассмотренный контур: СМ ТЕХНО «1С (чтения оплат в приложении нет)», SIRNICE «Банковские выписки и номер счёта в сделке — сопоставление не настроено»>, reason:'Источник оплат для компании не подключён — сверка не выполняется', …null}`. Создание согласия или отметка менеджера состояние оплаты не меняют.

### B5. Воронка — `stock_sync_web/offer_funnel.py` + `GET /api/crm/offer-funnel`

Параметры: `start`, `end` (даты `YYYY-MM-DD`, МСК, включительно; ≤ 92 дней, иначе 422), `responsible_id?`, `metric?` + `items=1` (список для числа). Только admin и наблюдатель (`can_view_admin_data`/`can_view_company_records`), иначе 403. В `OBSERVER_READ_ROUTES`.

```ts
type FunnelMetric = { id: 'supply_response'|'answer_to_send'|'sent_chains'|'paid_conversion'|'no_next_step'|'loss_reasons'|'no_contact_share';
  label: string; value: number|null; unit: 'hours'|'count'|'rub'|'percent'; median_hours?: number|null; avg_hours?: number|null;
  count: number; denominator: number|null; sum: number|null; state: 'ok'|'unverified'|'no_data';
  period_basis: string; source: string; breakdown?: { key: string; label: string; count: number; sum: number }[] };
type OfferFunnel = { company_name: string; start: string; end: string; metrics: FunnelMetric[];
  coverage: { requests_since: string|null; request_offer_links_since: string|null; sent_offers: number; legacy_first_sent: number; note: string };
  items?: { kind: 'request'|'offer'|'chain'; request_id: number|null; request_number: string|null; offer_id: number|null; offer_number: string|null;
            client_name: string; responsible_name: string; at: string; value_hours: number|null; amount: number|null }[] };
```
Определения (каждое — в `period_basis`/`source`):
- `supply_response`: заявки, переданные в снабжение в периоде (`request_supply.sent_at`); время до первого сообщения `kind='answer'`; знаменатель — переданные; `count` — получившие ответ.
- `answer_to_send`: заявки с первым ответом в периоде; время до самой ранней `first_sent_at` среди КП заявки; знаменатель — заявки с ответом; КП с `first_sent_source='legacy'` исключаются и считаются в покрытии.
- `sent_chains`: цепочки (все КП одной заявки = одна цепочка; КП без заявки — своя) с первой отправкой в периоде; сумма — `total_amount` последнего отправленного КП цепочки.
- `paid_conversion`: `state='unverified'`, `value=null`, пока для компании нет источника оплат (B4); с источником — цепочки со `reconciled` / `sent_chains`.
- `no_next_step`: снимок на момент запроса — открытые отправленные цепочки (не закрыты, без активного согласия), у которых нет активного перезвона ни по одному КП; число и сумма.
- `loss_reasons`: КП, закрытые в периоде (`closed_at`), разбивка по причинам, число и сумма (цепочка один раз, по последнему КП).
- `no_contact_share` (пилот): из `sent_chains` — доля цепочек, у КП которых ни разу не было перезвона (`crm_reminders.offer_id`, любой статус).
- `items=1&metric=X` → ровно те записи, из которых сложены `count` (для `loss_reasons` — с `breakdown` ключом `reason`).

### F0. Подписи стадий КП — `sm-techno-web/components/offers/offer-status.ts`

```ts
export type OfferStage = 'draft'|'sent'|'accepted'|'closed';
export type ActionBucket = 'answer_no_offer'|'offer_not_sent'|'contact_due'|'accepted_no_invoice';
export const CLOSE_REASON_LABELS: Record<'price'|'deadline'|'no_part'|'no_answer'|'not_fit', string>; // Цена, Срок, Нет детали, Нет ответа, Не подошло
export function offerStageView(offer: {stage?: OfferStage; sentAt?: string|null; closure?: {reason: string}|null}): { stage: OfferStage; label: string; tone: StatusTone };
export function offerNextStep(offer): string;           // «Отметить отправку» | «Назначить перезвон» | «Перезвон дд.мм чч:мм» | «Проверить перед счётом» | «—»
export const BUCKET_LABELS: Record<ActionBucket, string>;  // «Ответ есть, КП нет», «КП готово, не отправлено», «Отправлено, пора связаться», «Клиент согласился, счёта нет»
export function formatMoscowDateTime(value: string|null): string;   // через parseServerDate
```
`StatusTone` — из `request-status.ts`. Блок КП заявки (`request-lines-api.ts` `offerStatusLabel`), журнал и карточка КП переходят на `offerStageView`.

### F1. Очередь — `components/crm/action-queue/*`

- `use-action-queue.ts`: `useActionQueue({companyId, bucket?, responsibleId?, onlyStuck?, limit?})` → `{data, loading, error, reload}`; запрос `GET /api/crm/action-queue` с `X-Company-Id`; опрос 30 с и после каждого действия.
- `action-queue-panel.tsx` `<ActionQueuePanel companyId />` — компактный блок для `/crm`: 4 счётчика-ссылки на `/crm/actions?bucket=…`, до 5 карточек, «Все действия». Пусто → «Действий нет — все КП и ответы снабжения обработаны».
- `action-queue-page.tsx` — `app/(crm-workspace)/crm/actions/page.tsx`: вкладки групп, фильтры в URL (`bucket`, `responsible`, `stuck`), фильтр ответственного у admin/observer, список карточек.
- `action-card.tsx` `<ActionCard item companyId onDone />` — карточка (история 6) + основное действие (история 7); клик по телу — переход в запись.
- `offer-action-sheets.tsx`: `<MarkSentSheet>`, `<CallbackSheet>` (назначить/перенести: дата-время МСК; admin — выбор исполнителя; ключ операции стабилен на время шторки), `<CompleteCallbackSheet>` (результат), `<CloseOfferSheet>` (причина + комментарий). Используются и в очереди, и на карточке КП. Все на `CrmSheet`.
- `lib/api.ts`: `fetchActionQueue`, `scheduleOfferCallback`, `completeOfferCallback`, `closeCommercialOffer`, `reopenCommercialOffer`, `acceptCommercialOffer`, `revokeOfferAcceptance`, `fetchOfferAcceptance`, `fetchOfferFunnel`. `lib/types.ts`: `CommercialOffer` + `stage, firstSentAt, closure, callback, acceptedAt, canWrite`.

### F2. Журнал и карточка КП — `app/commercial-offers/page.tsx`, `[id]/page.tsx`

- Журнал: фильтр стадии и поиск (номер, клиент, номер заявки) — клиентские, на обеих ширинах; колонка «Статус» — `offerStageView`, «Следующий шаг» — `offerNextStep`; на < 768 px вместо таблицы — список карточек `offer-journal-cards.tsx` (клиент, номер, сумма, статус, следующий шаг, ссылки КП и заявки, «Excel»); даты — `formatMoscowDateTime`.
- Карточка КП: блок «Следующий шаг» с теми же шторками (отметка отправки, перезвон, закрыть/вернуть), блок «Цепочка» (заявка → согласие → «Счёт: не связан» → «Оплата: <PaymentStatus>»), кнопка «Клиент согласился» (стадия `sent`) → `<AcceptanceSheet>` (строки с флажком и количеством), блок «Проверка перед счётом» (при `?check=1` открыт и прокручен) по `InvoiceCheck`.

### F3. Воронка — `components/admin-dashboard/offer-funnel.tsx` на `/dashboard`

Период (по умолчанию последние 7 дней МСК), фильтр ответственного, карточки метрик с подписью «период · знаменатель · источник», блок «Покрытие», клик по числу → таблица записей (`items=1`), режим «Сравнить периоды» (два диапазона, метрики `answer_to_send` и `no_contact_share` рядом). Компактно, не ломает существующий toolbar/chart/manager list.

## Швы для тестов

- Backend pytest: `tests/auth/test_offer_actions.py` (B0–B2: миграция и повтор, первая отправка, перезвон: создание/перенос/завершение/гонка/A+B, закрытие), `tests/auth/test_action_queue.py` (B3: группы, видимость менеджер/admin/наблюдатель/снабженец, обе компании), `tests/auth/test_offer_acceptance.py` (B4: 7 из 10, повтор, отмена, цена изменилась, склад недоступен, оплата через заглушку: expected/partial/reconciled/unmatched), `tests/auth/test_offer_funnel.py` (B5: фиксированный набор, числа = длины списков, цепочки, покрытие, права). Параметризация компаний — `COMPANIES` и `_setup` из `tests/auth/test_request_lines.py`; образец КП — `tests/auth/test_request_offers.py`.
- Frontend vitest: `tests/crm/offer-status.test.ts`, `tests/crm/action-queue.test.tsx`, `tests/crm/offer-journal-mobile.test.tsx`, `tests/crm/offer-acceptance.test.tsx`, `tests/crm/offer-funnel.test.tsx` — моки по образцу `tests/crm/offer-journal-request.test.tsx` и `mobile-attention.integration.test.tsx`.
- E2E: `tests/e2e/action-queue.spec.ts` (этап 1, обе компании, менеджер и admin), `tests/e2e/offer-acceptance.spec.ts` (этап 2), `tests/e2e/offer-funnel.spec.ts` (этап 3); проекты `chromium-390`, `chromium-1280`, `webkit-iphone` (новый, `devices['iPhone 13']`, эмуляция); скриншоты в `.autopilot/<dir>/screenshots/`.

## Что построили законченные таски

(дополняется после каждого таска)

### Таск 01 (готов)
- Миграция `2026-12-06-offer-actions-v1` ровно по B0 (`offer_actions.migrate` / `migration_present`).
- `offer_actions`: `offer_stage(row)` (читает `closure_reason|closure`, `accepted_at|acceptance`, `first_sent_at`, `sent_at`), `record_first_send_in_tx(conn, offer_id, actor_id) -> bool`, `default_offer_state(row)`, `offer_crm_client_id(db, row)`, `CLOSE_REASONS`. `OfferActions(service)`: `schedule_callback`, `complete_callback`, `close`, `reopen`, `callback_for`, плюс `states(conn, ids) -> {id: {closure, accepted_at, callback}}`, `annotate(actor, rows)` (добавляет camelCase-поля B2), `can_write(actor, offer)` (static). Новые модули 04 используют `states`/`annotate`/`can_write`, а не свои копии.
- Маршруты B2: `POST /api/commercial-offers/{id}/callback`, `/callback/complete`, `/close`, `/reopen` (ответ `{offer}`); `mark-sent` пишет `first_sent_*` и активность сделки только при первой отправке, транзакция IMMEDIATE.
- Все сериализации КП (список, деталь, from-draft, from-excel, mark-sent) несут `stage, firstSentAt, closure, callback, acceptedAt, canWrite`. `OfferCallback` дополнительно содержит `offerId`.
- `operationKey` перезвона проверяется (regex, иначе 422), но не хранится — дубли исключены транзакцией IMMEDIATE и частичным индексом. Не-admin с чужим `assigneeId` → 403.
- B3: `action_queue.ACTION_BUCKETS`, `ActionQueue(context).build(bucket, responsible_id, only_stuck, now=None)`, `GET /api/crm/action-queue` (неизвестный `bucket` → 422), в `OBSERVER_READ_ROUTES`. `counts` учитывают фильтры `responsible_id` и `only_stuck`, но не `bucket` и не предел 200 — фронт берёт счётчики из ответа без `bucket`. `stuck_count` не зависит от `only_stuck`.

### Таск 02 (готов)
- `components/offers/offer-status.ts`: `offerStageView`, `offerNextStep`, `formatMoscowDateTime(value, {year?})`, `sinceLabel(bucket, since, now?)`, `CLOSE_REASON_LABELS`, `CLOSE_REASONS`, `BUCKET_LABELS`, `BUCKETS`; типы `OfferStage`, `ActionBucket`, `CloseReason`. Подпись черновика везде «Черновик» (блок КП заявки раньше писал «Создано»).
- `components/crm/action-queue/offer-action-sheets.tsx`: `MarkSentSheet`, `CallbackSheet`, `CompleteCallbackSheet`, `CloseOfferSheet`, `callbackPresets`. Общие пропсы `{open, onClose, offerId, offerNumber, companyId?}`, содержимое монтируется только при `open`. `MarkSentSheet`/`CloseOfferSheet` — `onDone(details)`; `CallbackSheet` — `current?`, `assignees?`, `onDone(callback)`; `CompleteCallbackSheet` — `callback`, `onReschedule?`, `onDone(callback)`. Карточка КП (таск 03) переиспользует их.
- Также `useActionQueue`, `ActionQueuePanel`, `ActionQueuePage`, `ActionCard`; страница `app/(crm-workspace)/crm/actions/page.tsx`; вкладка «Требует действия» последней в `CrmSectionNav`.
- `lib/api.ts`: `fetchActionQueue(companyId, {bucket, responsibleId, onlyStuck}, signal)`, `scheduleOfferCallback`, `completeOfferCallback`, `closeCommercialOffer`, `reopenCommercialOffer` (последний аргумент — необязательный `companyId`); `markCommercialOfferSent` получил необязательный `companyId`. `lib/types.ts`: `CommercialOffer` + `stage, firstSentAt, closure, callback, acceptedAt, canWrite` (необязательные), `OfferCallback`, `OfferClosure`, `ActionItem`, `ActionQueue`. Не сделаны (таск 05): `acceptCommercialOffer`, `revokeOfferAcceptance`, `fetchOfferAcceptance`, `fetchOfferFunnel`.
- «Без срока» при передаче в снабжение уже было (`components/supply/request-chat.tsx`), теперь покрыто тестом.
- E2E `request-offer.spec.ts:112` и `request-picks.spec.ts:111` ждут подпись «Создано» в блоке КП заявки — теперь «Черновик»; исправляет таск 03.

### Таск 04 (готов)
- `offer_acceptance.OfferAcceptance(context)`: `get(actor, id)`, `accept(actor, id, lines, note, operation_key)`, `revoke(actor, id, acceptance_id)`, `invoice_check(actor, id) -> InvoiceCheck|None`. Формы — B4. Маршруты: `GET`/`POST /api/commercial-offers/{id}/acceptance`, `POST …/acceptance/revoke {acceptanceId}`; каждый отвечает `{acceptance, check, payment}`. Отдельного маршрута проверки нет: `check` приходит в этом ответе и только при активном согласии.
- Без строки баланса склада проверка берёт цену каталога; источник «Каталог (<компания>, остатков по складам нет)». Принятие пишет событие заявки `offer_accepted` (подпись в `request-detail.tsx` `labels` — таск 05), отмена события не пишет.
- `offer_payments`: `PaymentSource.status(conn, offer_id, acceptance: dict|None)`, `payment_sources()`, `register_payment_source(company_id, src)`, `payment_status(conn, company_id, onec_enabled, offer_id, acceptance)`. В рабочем коде реестр пуст → `unverified` с названием рассмотренного контура в `source`. Источник вызывается и без согласия.
- `offer_funnel.OfferFunnel(context).build(...)`; `GET /api/crm/offer-funnel?start&end&responsible_id&metric&items&reason`. `start`/`end` необязательны (по умолчанию последние 7 дней МСК), предел 92 дня включительно. Фильтр ответственного по цепочке — автор представительного КП. Новый параметр `reason` фильтрует записи `loss_reasons`; у каждой записи есть поле `reason` (null вне потерь). `breakdown` у `loss_reasons` — только ненулевые причины в порядке `CLOSE_REASONS`. У `no_next_step` `unit='count'`, рубли — в `sum`. Метрики часов без случаев — `state='no_data'`, `value=null`. Сравнение периодов — два вызова с разными датами.

### Таск 06 (готов)
- `action_queue.QUEUE_HORIZON_DAYS = 30`; граница включительная, точка отсчёта — `now` в `build`. Контракт API прежний. `_instant` разбирает наивную строку как UTC. `answer_no_offer` считает горизонт по первому ответу снабжения (иначе `answered_at`).

### Таск 03 (готов)
- `components/offers/offer-journal-cards.tsx`: `OfferJournalCards({offers, companyId, onDownload})`, `OfferStageBadge({offer})`, `offerRequestLabel`, `formatOfferMoney`. Ключ ширин колонок журнала — `sm-techno-commercial-offers-table-widths-v3` (добавлена колонка «Следующий шаг»).
- Карточка КП: блок «Следующий шаг» со шторками F1; прежняя форма «Отметить отправленным» в боковой панели заменена шторкой. После close/reopen карточка перезагружает данные: `lib/api.ts` типизирует их ответ как `CommercialOfferDetails`, а сервер отдаёт `{offer}` — тип чинит таск 05. У admin на карточке нет выбора исполнителя перезвона (по умолчанию автор КП).
- Playwright-проект `webkit-iphone` = `devices["iPhone 13"]` (эмуляция). E2E `action-queue.spec.ts` (16/16/14+2 skip). Скриншоты — `.autopilot/<dir>/screenshots/`.

### Таск 05 (готов)
- `lib/api.ts`: `acceptCommercialOffer(id, {operationKey, lines:[{lineId, qty}], note?}, companyId?)`, `revokeOfferAcceptance(id, acceptanceId, companyId?)`, `fetchOfferAcceptance(id, companyId?)` → `OfferAcceptanceState{acceptance, check, payment}`, `fetchOfferFunnel({start, end, responsibleId, metric, items, reason}, companyId?, signal?)`; `closeCommercialOffer`/`reopenCommercialOffer` → `{offer}` (`CloseOfferSheet.onDone` получает `{offer}`). Типы: `OfferAcceptance`, `InvoiceCheck`, `PaymentStatus`, `OfferAcceptanceState`, `FunnelMetric`, `FunnelItem`, `OfferFunnel`.
- Компоненты: `AcceptanceSheet`, `OfferChain`/`PaymentStatusView`, `InvoiceCheckBlock` (сворачиваемый, открыт при `?check=1`), `OfferAcceptancePanel`, `OfferFunnel` (на `/dashboard` после `<Dashboard/>`, только `canViewAdminData`; список ответственных — из `/api/crm/action-queue`).
- Тестовый лаунчер: `POST /api/e2e/offer-stock` (только admin, только в `tests/support/run_auth_backend.py`) двигает цену, остаток и склад синтетического товара.

### F1 (готов)
- `GET /api/commercial-offers/{id}/callback-assignees` → `{assignees:[{user_id, name}]}` (только admin); `OfferActions.callback_assignees(actor, offer_id)`; `record_first_send_in_tx(conn, offer_id, actor_id, now=None)`; `schedule_callback` → 422 «Исполнитель не видит это КП». Перенос без `assigneeId` сохраняет исполнителя; исполнитель активного перезвона переносит и завершает.
- `fetchOfferCallbackAssignees(offerId, companyId?)`, тип `OfferCallbackAssignee`; `CallbackSheet` — проп `chooseAssignee?: boolean` вместо `assignees`; `ActionCard` без `assignees`. `offer-status.ts` + `OFFER_STAGE_LABELS`, `NO_CALLBACK_LABEL`, `callbackLabel`, `callbackDueView`, `callbackIsDue`.
- Журнал, карточка КП и воронка обёрнуты в `.crm-request-ui` (CSS не менялся). `webkit-iphone` ограничен `testMatch` тремя спеками.
