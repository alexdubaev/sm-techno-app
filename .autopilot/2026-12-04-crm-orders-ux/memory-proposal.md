# Предложение к AGENTS.md (заявки, снабжение, CRM)

Корневой `AGENTS.md` и `sm-techno-web/AGENTS.md` не тронуты. Каждый пункт готов к вставке. Команды P2 (кроме manager e2e), P5–P8 запускались и прошли в этой сборке; P11 — известный сбой, не команда для проверки.

## Что в AGENTS.md теперь неверно

P1. Заменить в «Frontend → Тесты» `npm run lint` на `npm run lint:ci` (CI гоняет именно его: oxlint плюс строгая базовая линия react-compiler в `sm-techno-web/lint-baseline/react-compiler.json`; исправленная диагностика из базы тоже роняет проверку, базу обновляют осознанно). Голый `npm run lint` CI не запускает.

P2. Добавить в «Frontend → Тесты» то, что CI запускает сверх списка: `cd sm-techno-web; node --test tests/*.test.mjs` (прошло, 86 тестов) и `npm run test:manager:e2e` (не запускалось).

## Указатели

P3. Архитектура заявок, снабжения и CRM-навигации: `docs/architecture.md`, раздел «Заявки, снабжение и CRM» (текст раздела — P19; файл уже существовал, поэтому он не перезаписан).

P4. Решения и термины по заявкам: `docs/adr/0008-request-supply.md` … `0014-notice-kinds-migration.md`, словарь — `CONTEXT.md` («Заявка», «Передача в снабжение», «Свободная заявка», «Запросить повторно», «Подборка»).

## Команды

P5. Backend, только заявки (в worktree нет `.venv`, берём из основного checkout): `D:/codex/sm-techno-app/.venv/Scripts/python.exe -m pytest tests/auth/test_request_supply_actions.py -q --strict-markers`. Остальные файлы заявок: `tests/auth/test_request_board.py`, `test_request_supply.py`, `test_request_deals.py`, `test_request_telegram.py`, `test_requests_access.py`. Весь `tests/auth` — та же команда с `tests/auth`.

P6. Frontend, часть vitest: `cd sm-techno-web; npx vitest run --config vitest.auth.config.ts tests/crm` (заявки и снабжение лежат там же: `tests/crm/request-*.test.*`, `supply-queue.test.tsx`, `requests-start.test.tsx`). Экранные тесты с моками `/api/requests` и `/api/supply`: образец `tests/settings/request-access-loss.test.tsx`.

P7. E2E заявок (PowerShell, из `sm-techno-web`; backend поднимается на 18000, frontend на 13000, порты зашиты в `playwright.auth.config.ts` и должны быть свободны; проекты ширин `chromium-390`, `chromium-1280`, `chromium-1600`): `$env:SM_TECHNO_TEST_PYTHON='D:\codex\sm-techno-app\.venv\Scripts\python.exe'; npm run test:auth:e2e -- --project=chromium-390 --project=chromium-1600 tests/e2e/supply-queue.spec.ts`. Другие спеки заявок: `request-board.spec.ts`, `request-supply.spec.ts`, `request-chat-history.spec.ts`, `desktop-requests.spec.ts`, `client-request-link.spec.ts`.

P8. Ручной стенд с синтетической БД (bash, два терминала; сид и учётка — в `tests/support/run_auth_backend.py`): `SM_TECHNO_E2E_BACKEND_PORT=18000 python tests/support/run_auth_backend.py` и `cd sm-techno-web; BACKEND_API_BASE_URL=http://127.0.0.1:18000 npm run dev -- --hostname 127.0.0.1 --port 13000`. В PowerShell переменные задаются через `$env:ИМЯ='значение'`.

P9. Переменные окружения (только имена): `SM_TECHNO_TEST_PYTHON` (интерпретатор для e2e), `SM_TECHNO_E2E_BACKEND_PORT` (порт тестового backend, по умолчанию 18000), `BACKEND_API_BASE_URL` (куда frontend проксирует `/api`), `SM_TECHNO_REQUEST_TELEGRAM_BOT_TOKEN`, `SM_TECHNO_REQUEST_TELEGRAM_BOT_USERNAME`, `SM_TECHNO_REQUEST_TELEGRAM_SITE_ORIGIN` (все три нужны для Telegram-уведомлений; без валидного набора `load_config()` в `stock_sync_web/request_notifications.py` возвращает None и Telegram выключен, заявки работают). Не задавать их в тестах: e2e-раннер (`tests/support/run-isolated-playwright.mjs`) отдаёт процессам только allowlist.

## Ловушки

P10. `next dev` и `next build` переписывают `sm-techno-web/AGENTS.md` и `sm-techno-web/next-env.d.ts`. После запуска вернуть: `git checkout -- sm-techno-web/AGENTS.md sm-techno-web/next-env.d.ts`. Не коммитить.

P11. Полный `python -m pytest tests` на Windows даёт два сбоя окружения вне заявок: `os.geteuid` в `test_converter_broker_linux` и фильтр `tarfile` в Python 3.10.11. Для заявок хватает `tests/auth`.

P12. Схема: миграции — кортеж `WEB_MIGRATIONS` в `stock_sync_web/database.py`; у каждой есть проверка «уже применено» в `_migration_target_is_present` (там же). Новый вид уведомления заявки потребует новой миграции: `CHECK` таблицы `request_notification_events` не меняется через `ALTER`, миграция `2026-12-04-request-notice-kinds-v1` пересобирает её вместе с `request_telegram_outbox` (ADR 0014). Перед выпуском — проверка на копии рабочей БД и backup.

P13. Непрочитанные: `unread_count` не считает сообщения `kind='handoff'`, но `first_unread_message_id` может на них указывать (ссылка снабженца опирается на это). Чужой менеджер получает 0 (ADR 0010). Правило живёт в `stock_sync_web/request_board.py` (`list_requests`) и `request_supply.py` (`add_supply_state`), менять только в обоих местах сразу.

P14. Время заявок приходит наивной UTC-строкой без зоны (`updated_at`, `activity_at`, `answered_at`). Разбирать только через `parseServerDate` из `sm-techno-web/components/requests/request-status.ts`, не `new Date(строка)`.

P15. Возврат из заявки в карточку клиента: SIRNICE — `/crm?client=ID`, СМ ТЕХНО — `/crm?documents=ID&section=overview` (параметр `client=` там не читается, ADR 0013). Функция `clientPath` в `components/requests/request-board.tsx`.

P16. Имена URL-параметров `/requests` (`mine`, `preset`, `q`, `stage`, `layout`, `request`, `client`, `new`, `from`, `handoff`) и `/supply` (`queue`, `tab`) — часть сохранённых ссылок. Не переименовывать (ADR 0012). `mine` без параметра берётся из localStorage `crm-requests-mine:{companyId}:{userId}`.

P17. Подписи и тона статуса снабжения, срок и порядок срочности — только из `sm-techno-web/components/requests/request-status.ts` (`managerStatus`, `supplyStatus`, `dueView`, `sortByUrgency`, `sortSupplyQueue`) и чипов `request-status-chip.tsx`. Копий подписей в экранах не заводить (ADR 0009).

P18. Загрузка данных заявок: `useRequestData` (`components/requests/use-request-data.ts`), опрос 15 с; ревизии раздельные (`listRevision`, `detailRevision`, `stagesRevision`) в `request-board.tsx`. Отметка прочтения повышает только `listRevision`. Запросы к API — через `requestsApi` из `components/requests/request-api.ts`, не из `request-board.tsx` (цикл импортов).

## Раздел для `docs/architecture.md` (дописать в конец; ≤ 40 строк)

P19. Вставить как есть:

```
## Заявки, снабжение и CRM

Заявка — обращение клиента в базе одной компании (СМ ТЕХНО и SIRNICE: один интерфейс, разные данные). Заказы, счета и остатки 1С она не затрагивает. Все маршруты принимают `X-Company-Id`, сервер сам проверяет компанию, роль (`admin`, `user` = менеджер, `supplier`, `observer`) и владение заявкой.

### Backend (`stock_sync_web/`)
- `request_board.py` — этапы, список (`GET /api/requests`), создание, перенос, привязка клиента, архив и `restore`. Считает `unread_count`, `answer_unread`, `activity_at`.
- `request_supply.py` — передача (`handoff`), очередь (`GET /api/supply`), `claim`, `release`, `reopen`, `supply/due`, ответ, переписка и файлы (`/api/{requests|supply}/{id}/messages|files`). Наследует `RequestBoard`. Одна переписка на заявку, вложения хранятся в базе компании и отдаются через сервер.
- `request_deals.py` — явная команда «Создать сделку»: сделка `requested` и связь пишутся одной транзакцией, повтор возвращает ту же сделку. Финансовые данные СМ ТЕХНО не открываются.
- `request_notifications.py` — очередь Telegram (необязательна), воркер с повторами. Виды: `supply_requested`, `supply_claimed`, `manager_message` и прежние. Пишется из `request_supply.py` через переданный `queue_notification`.
- Роутеры подключаются в `stock_sync_api.py` (`get_requests_context`); схема — `WEB_MIGRATIONS` в `database.py`.

### Поток данных
1. Менеджер создаёт заявку (имени контакта достаточно), ведёт её по этапам доски.
2. «Передать в снабжение» — отдельное действие: комментарий, файлы, срок необязательны. Этап и сделка не меняются.
3. Снабженец из очереди берёт заявку (`claim`), может снять (`release`) до ответа, отвечает (`answer`).
4. Создатель читает ответ (`answer_unread` гаснет), при неполном ответе — `reopen` с комментарием тому же исполнителю.
5. Статус снабжения (`none|pending|claimed|answered`) не двигает этап. Сделка создаётся отдельной командой.

### Frontend (`sm-techno-web/components/`)
- Маршруты `app/(crm-workspace)/{crm,requests,supply}`; общая навигация — `crm/crm-section-nav.tsx`.
- `requests/` — оркестратор `request-board.tsx`, список `request-list.tsx`, доска `request-kanban.tsx`, шапка и фильтры `requests-toolbar.tsx`, карточка `request-detail.tsx`, создание `request-create-sheet.tsx`.
- `supply/` — очередь `supply-queue.tsx`, мастер-деталь `supply-workspace.tsx`, переписка `request-chat.tsx` (черновики в `sessionStorage`).
- `crm/` — блок «Заявки» в карточке клиента `client-requests-panel.tsx`, лента «Требуют внимания» `crm/mobile/mobile-crm-home.tsx`, шторка и кнопка `crm-sheet.tsx`, `crm-fab.tsx`.
- Статус, срок, срочность — один модуль `requests/request-status.ts`. Фильтры — в URL (`requests/use-request-filters.ts`), данные — `use-request-data.ts`.

### Соглашения
- Клиент и товар в клиентских данных — `document_name` / `full_name`.
- Сервер отдаёт исходные поля, подписи и сортировку считает клиент (список целиком, без пагинации).
- Экранные таблицы и радиус 12 px в «Стекле» меняются централизованно; обе темы («Стекло», «Классическая») должны работать.
- Решения: `docs/adr/0008`–`0014`.
```

## Новые подразделы (дословно)

P20.

### Правка без автопилота

Мелкий баг или доводка после сборки — обычная сессия, без прогона.

Сначала прочитай:
1. `.autopilot/PROGRESS.md` — что не доделано, известные баги, о чём договорились с пользователем.
2. Что правили после последней сборки — первая строка таблицы в «История git».
3. Только если правка их касается: почему сделано так — `docs/adr/`; что значат слова — `CONTEXT.md`;
   что именно просили — `manifest.md` в папке сборки (указана в начале `PROGRESS.md`).

После правки:
- коммит — по правилам из «История git»;
- строка в «Правки без автопилота» в `PROGRESS.md`: дата — что — почему;
- починенный пункт из «Не доделано» или «Известные баги» — удали;
- договорились с пользователем о том, что следующая сборка не должна пересматривать, —
  строка в «Договорились», его словами.

P21.

### История git

Целиком не читай — бери срез под вопрос:

| Вопрос | Команда |
|---|---|
| что правили после последней сборки | `git log --oneline "$(git log -1 --format=%h --grep='^Autopilot: сборка сдана')"..HEAD -- . ':(exclude).autopilot'` |
| всё, что делали ради требования | `git log --oneline --grep="R02"` |
| история файла | `git log --oneline -10 -- <файл>` |
| когда появился или исчез код | `git log --oneline -S "<фрагмент>"` |
| почему строка такая | `git blame -L <с>,<по> <файл>`, затем `git show <sha>` |
| что внутри коммита | `git show --stat <sha>` |

Срез длиннее ~30 коммитов — отдай его субагенту и возьми выжимку в десять строк.

Коммит: заголовок — что (`fix: даты в одном формате`), тело — почему, трейлер
`--trailer "Requirements: R02"`, если правка касается требования из `manifest.md`.
Заголовок `Autopilot: сборка сдана` пишет только автопилот — по нему находят последнюю сборку.
