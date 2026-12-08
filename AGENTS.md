# AGENTS.md

## Проект
- Frontend: `Next.js 16` (`App Router`), `React 19`, `TypeScript`, `Tailwind CSS 4`
- Backend API: `FastAPI`
- Локальная база: `SQLite` (`stock_sync.db`)
- Интеграции и импорт: `pandas`, `openpyxl`, локальная интеграция с `1С`
- Запуск и обслуживание: `PowerShell` / `bat`

## Базовые команды

### Полный запуск приложения
- `start_all.bat`
- остановка: `stop_all.bat`

### Backend
- `.\.venv\Scripts\python.exe -m uvicorn stock_sync_api:app --host 0.0.0.0 --port 8000`
- служебный скрипт: `.\scripts\run_backend_service.ps1`

### Frontend
- `cd sm-techno-web`
- dev: `npm run dev -- --hostname 127.0.0.1 --port 3000`
- build: `npm run build`
- start: `npm run start -- --hostname 0.0.0.0 --port 3000`
- lint: `npm run lint:ci` (так проверяет CI: oxlint и строгая базовая линия react-compiler в `sm-techno-web/lint-baseline/react-compiler.json`)
- typecheck (ad hoc): `npx tsc --noEmit`

### Тесты
- Backend: `python -m pytest tests/auth -q --strict-markers`, затем `python -m pytest tests -q --strict-markers`.
- Frontend: `npm ci`, `npm run test:auth`, `npm run test:settings`, `npm run lint:ci`, `npx tsc --noEmit --incremental false`, `npm run build`, `npm run test:auth:e2e`. CI сверх этого запускает `node --test tests/*.test.mjs` и `npm run test:manager:e2e`.
- Тесты запускаются в отдельной копии с временными БД/storage и синтетическим Fernet-ключом. Не передавать рабочие настройки 1С. E2E запускать только через npm script с allowlist окружения.

## Обязательные правила
- В мобильной CRM СМ ТЕХНО и SIRNICE масштаб интерфейса фиксирован на 100% на всех экранах, включая встроенную почту, предпросмотр и редактор письма. Не возвращать увеличение двумя пальцами, двойным касанием или при фокусе в поле. Сохранять обычную прокрутку и размер текста редактируемых полей от 16 px. При изменении общих стилей, viewport или встроенных документов проверять это правило.
- Не ломать существующую логику остатков, резервов, счетов, заказов, складов и импорта Excel.
- Не менять API-контракты, схему данных, миграции и интеграцию с 1С без отдельного подтвержденного плана.
- Для отображения, поиска, журналов, КП, договоров, спецификаций и имен файлов клиента использовать наименование для документов из 1С: `Наименование для документов` / `НаименованиеПолное` (`document_name` / `full_name`). Поле `Наименование в программе` / `Description` / `name` не должно подставляться в печатные формы и клиентские снапшоты, кроме аварийной совместимости со старыми пустыми данными.
- Для сложных задач сначала составлять план, затем работать этапами.
- Перед завершением запускать доступные проверки и кратко фиксировать, что именно было изменено и что было проверено.
- Если в рабочем дереве есть чужие или неожиданные изменения, не откатывать их автоматически.

## Ветки и интеграция

- Единственная постоянная линия разработки и интеграции — `main`; постоянную `develop` не создавать.
- Новые задачи: свежая `origin/main`, отдельная короткоживущая `codex/<задача>` и отдельный worktree/клон. Не переключать чужой dirty checkout, не прятать его автоматически через stash.
- Включение изменений только через PR в main и фактические обязательные проверки. После включения временная ветка удаляется с проверкой зависимостей и сохранением нужного архивного состояния.
- Основной локальный checkout обычно должен находиться на актуальном `main`; реализацию вести в отдельной временной ветке/worktree. После подтверждённого merge проверить merge в `main`, выполнить `fetch` и fast-forward основного checkout.
- Не считать задачу завершённой, если обновлён только указатель `main`, а основной checkout остался на старой ветке задачи. Не переносить опубликованные файлы в старую ветку как неотслеживаемые.
- Если основной checkout dirty, сначала выяснить, какие изменения уникальны, и сохранить их вне Git до синхронизации. Не сбрасывать, не прятать через stash, не очищать и не перезаписывать чужие изменения; при невозможности безопасной синхронизации сообщить о блокере.
- Удалять собственную временную ветку и worktree только после подтверждённого merge и сохранения нужных данных. Чужие ветки и worktree не удалять.
- Архивный аннотированный тег `archive/<дата>/<ветка>` фиксирует явный SHA; это не стабильный релиз. Существующие теги не перезаписывать.
- Порядок: [release-workflow](docs/release-workflow.md), [deployment-source-of-truth](docs/deployment-source-of-truth.md), [frontend](docs/FRONTEND_WORKFLOW.md).
- `docs/superpowers/`, `sm-techno-web/docs/superpowers/`, `.superpowers/` — исторические планы/отчёты, не текущие инструкции. Читать только для конкретной исторической задачи.

## Деплой — отдельная операция

Слияние PR, публикация архивного тега и удаление ветки не являются разрешением на выпуск или деплой. Перед любой публикацией проверить автоматические внешние триггеры, согласовать целевой контур и точный SHA из main. Если дерево merge-коммита совпадает с деревом проверенной головы PR, CI на `main` перед выпуском не ждать (решение владельца 2026-11-06, подробности в [release-workflow](docs/release-workflow.md)).

Sites и Vercel не используются и исключены из контуров публикации; Vercel Git deployments отключены в обеих конфигурациях. Не обращаться к ним как к целям деплоя и не блокировать merge/release из-за их прежнего статуса или зеркал.

Доступ к VPS `91.227.68.176` через настроенный локальный SSH alias проверен 2026-10-27. Зафиксированный на эту дату runtime: `/srv/sm-techno-test/app`, Git `main` на SHA `1cdd3adaf4f7dffdcb195e514acde00145a0c9a9`; Compose-проект `sm-techno-test`, frontend и backend healthy. Это наблюдение не подтверждает будущий runtime SHA и не является разрешением на публикацию. Команды доступа, безопасное хранение ключа и ограничения описаны в [local-vps-access](docs/local-vps-access.md). Процедура обслуживания — в [isolated-vps-test-deployment](docs/isolated-vps-test-deployment.md).

Не изменять DNS, Caddy, чужие контейнеры/сети/тома, рабочую БД/storage и настройки 1С. Перед отдельным деплоем необходим проверенный согласованный backup; не подменять каталог data SQLite-файлом. Не выполнять фоновые обмены и записи в рабочую 1С из тестов.

<!-- autopilot:start -->
## Заявки, снабжение и CRM — для работы

### Указатели
- Архитектура заявок, снабжения и CRM-навигации: `docs/architecture.md`, раздел «Заявки, снабжение и CRM».
- Решения и термины по заявкам: `docs/adr/0008-request-supply.md` … `0014-notice-kinds-migration.md`, словарь — `CONTEXT.md` («Заявка», «Передача в снабжение», «Свободная заявка», «Запросить повторно», «Подборка»).

### Команды
- Backend, только заявки (в worktree нет `.venv`, берём из основного checkout): `D:/codex/sm-techno-app/.venv/Scripts/python.exe -m pytest tests/auth/test_request_supply_actions.py -q --strict-markers`. Остальные файлы заявок: `tests/auth/test_request_board.py`, `test_request_supply.py`, `test_request_deals.py`, `test_request_telegram.py`, `test_requests_access.py`. Весь `tests/auth` — та же команда с `tests/auth`.
- Frontend, часть vitest: `cd sm-techno-web; npx vitest run --config vitest.auth.config.ts tests/crm` (заявки и снабжение лежат там же: `tests/crm/request-*.test.*`, `supply-queue.test.tsx`, `requests-start.test.tsx`). Экранные тесты с моками `/api/requests` и `/api/supply`: образец `tests/settings/request-access-loss.test.tsx`.
- E2E заявок (PowerShell, из `sm-techno-web`; backend поднимается на 18000, frontend на 13000, порты зашиты в `playwright.auth.config.ts` и должны быть свободны; проекты ширин `chromium-390`, `chromium-1280`, `chromium-1600`): `$env:SM_TECHNO_TEST_PYTHON='D:\codex\sm-techno-app\.venv\Scripts\python.exe'; npm run test:auth:e2e -- --project=chromium-390 --project=chromium-1600 tests/e2e/supply-queue.spec.ts`. Другие спеки заявок: `request-board.spec.ts`, `request-supply.spec.ts`, `request-chat-history.spec.ts`, `desktop-requests.spec.ts`, `client-request-link.spec.ts`.
- Ручной стенд с синтетической БД (bash, два терминала; сид и учётка — в `tests/support/run_auth_backend.py`): `SM_TECHNO_E2E_BACKEND_PORT=18000 python tests/support/run_auth_backend.py` и `cd sm-techno-web; BACKEND_API_BASE_URL=http://127.0.0.1:18000 npm run dev -- --hostname 127.0.0.1 --port 13000`. В PowerShell переменные задаются через `$env:ИМЯ='значение'`.
- Переменные окружения (только имена): `SM_TECHNO_TEST_PYTHON` (интерпретатор для e2e), `SM_TECHNO_E2E_BACKEND_PORT` (порт тестового backend, по умолчанию 18000), `BACKEND_API_BASE_URL` (куда frontend проксирует `/api`), `SM_TECHNO_REQUEST_TELEGRAM_BOT_TOKEN`, `SM_TECHNO_REQUEST_TELEGRAM_BOT_USERNAME`, `SM_TECHNO_REQUEST_TELEGRAM_SITE_ORIGIN` (все три нужны для Telegram-уведомлений; без валидного набора `load_config()` в `stock_sync_web/request_notifications.py` возвращает None и Telegram выключен, заявки работают). Не задавать их в тестах: e2e-раннер (`tests/support/run-isolated-playwright.mjs`) отдаёт процессам только allowlist.

### Подводные камни
- `next dev` и `next build` переписывают `sm-techno-web/AGENTS.md` и `sm-techno-web/next-env.d.ts`. После запуска вернуть: `git checkout -- sm-techno-web/AGENTS.md sm-techno-web/next-env.d.ts`. Не коммитить.
- Полный `python -m pytest tests` на Windows даёт два сбоя окружения вне заявок: `os.geteuid` в `test_converter_broker_linux` и фильтр `tarfile` в Python 3.10.11. Для заявок хватает `tests/auth`.
- Схема: миграции — кортеж `WEB_MIGRATIONS` в `stock_sync_web/database.py`; у каждой есть проверка «уже применено» в `_migration_target_is_present` (там же). Новый вид уведомления заявки потребует новой миграции: `CHECK` таблицы `request_notification_events` не меняется через `ALTER`, миграция `2026-12-04-request-notice-kinds-v1` пересобирает её вместе с `request_telegram_outbox` (ADR 0014). Перед выпуском — проверка на копии рабочей БД и backup.
- Непрочитанные: `unread_count` не считает сообщения `kind='handoff'`, но `first_unread_message_id` может на них указывать (ссылка снабженца опирается на это). Чужой менеджер получает 0 (ADR 0010). Правило живёт в `stock_sync_web/request_board.py` (`list_requests`) и `request_supply.py` (`add_supply_state`), менять только в обоих местах сразу.
- Время заявок приходит наивной UTC-строкой без зоны (`updated_at`, `activity_at`, `answered_at`). Разбирать только через `parseServerDate` из `sm-techno-web/components/requests/request-status.ts`, не `new Date(строка)`.
- Возврат из заявки в карточку клиента: SIRNICE — `/crm?client=ID`, СМ ТЕХНО — `/crm?documents=ID&section=overview` (параметр `client=` там не читается, ADR 0013). Функция `clientPath` в `components/requests/request-board.tsx`.
- Имена URL-параметров `/requests` (`mine`, `preset`, `q`, `stage`, `layout`, `request`, `client`, `new`, `from`, `handoff`) и `/supply` (`queue`, `tab`) — часть сохранённых ссылок. Не переименовывать (ADR 0012). `mine` без параметра берётся из localStorage `crm-requests-mine:{companyId}:{userId}`.
- Подписи и тона статуса снабжения, срок и порядок срочности — только из `sm-techno-web/components/requests/request-status.ts` (`managerStatus`, `supplyStatus`, `dueView`, `sortByUrgency`, `sortSupplyQueue`) и чипов `request-status-chip.tsx`. Копий подписей в экранах не заводить (ADR 0009).
- Загрузка данных заявок: `useRequestData` (`components/requests/use-request-data.ts`), опрос 15 с; ревизии раздельные (`listRevision`, `detailRevision`, `stagesRevision`) в `request-board.tsx`. Отметка прочтения повышает только `listRevision`. Запросы к API — через `requestsApi` из `components/requests/request-api.ts`, не из `request-board.tsx` (цикл импортов).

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
<!-- autopilot:end -->
