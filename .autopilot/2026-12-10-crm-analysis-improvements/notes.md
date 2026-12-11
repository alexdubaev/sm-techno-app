# Заметки для исполнителей: где что лежит и как проверять

Справочник по коду на ветке `claude/crm-analysis-improvements-51919b` (= `origin/main` 0d1569f). Пути от корня worktree, фронтенд в `sm-techno-web/`. Строки проверены 2026-12-10. Пометка «(аудит)» значит, что строку взяли из аудита и не перечитывали. Не заменяет `AGENTS.md`: правила оттуда обязательны (масштаб 100% в мобильной CRM, `document_name` для клиента, без смены API/схемы/1С без плана).

## 0. Главное

- **R80 — утечки нет.** Код изолирован по компаниям, путаница ID невозможна. Расхождение на стенде вызвано e2e-фикстурой (раздел R80).
- **R39 уже покрыт.** Тест `sm-techno-web/tests/crm/request-filters.test.ts:88` проверяет два подряд `setFilters`, проходит. Запись про `setFilters` в PROGRESS можно удалять.
- **Новая миграция без ветки в `_migration_target_is_present` запускается на каждом старте** (метод возвращает `False` для неизвестной версии). Ветка обязательна (раздел 1).
- **Продление lease почты ломает сравнение гранта** в `mail_bridge.py` (раздел R14).
- **Структурные звонки, очередь клиентов и отметки номеров есть только у SIRNICE.** У СМ ТЕХНО эти эндпоинты отвечают 404 (раздел 1).
- **Turbopack не работает через junction `node_modules`.** Build и dev только с `--webpack` (раздел «Команды»).

## 1. Конвенции

**Две компании.**
- Backend: `service.onec_enabled` (СМ ТЕХНО = True, SIRNICE = False), `service.py:78` ставит `db.crm_allocation_enabled = not onec_enabled`. Сервис компании создаёт `CompanyRegistry._new_service` (`stock_sync_web/company_context.py:128`): своя SQLite `<data>/companies/<id>/stock_sync.db`, свой каталог `documents`/`commercial_offers`. `company_context.py:213`: `capabilities.onec = legacy and role != "supplier"`.
- Эндпоинты, закрытые для СМ ТЕХНО (404): `_crm_pipeline` (`stock_sync_api.py:2285`: `/calls`, `/deals`, `/manager-activity`), `_crm_allocation` (`:1776`: `/api/crm/queue`, `/allocation`, `/distribution`), `_phone_status_db` (`:2302`: отметки телефонов). `_require_onec()` (`:808`) закрывает 8 маршрутов 1С (`send-to-onec`, `orders/send`, `references/sync`, `crm/sync`, `onec/test`, `recover-onec`, `settings/system`).
- Frontend: `company.isLegacy`, `company.capabilities.onec`. В `components/crm-workspace.tsx`: `usesAllocation = company?.isLegacy === false` (`:140`, `:152`), `pipelineCompanyId = company && !company.capabilities.onec ? company.id : undefined` (`:170`, `:181`). Всё «структурное» (итог звонка, `CrmClientPhoneActions`, отчёт) гейтится ими. Любая новая фича в списке/карточке клиентов должна явно решить, что делает СМ ТЕХНО.
- Ссылка на карточку: СМ ТЕХНО `/crm?documents=ID&section=overview`, SIRNICE `/crm?client=ID` (ADR 0013; чтение параметров `crm-workspace.tsx:143-149`).
- Тестовая фикстура двух компаний: `tests/auth/test_company_crm_allocation.py:5-30` (`_owner` из `tests/auth/test_company_context.py`, `registry.create_company`, заголовок `X-Company-Id`).

**Миграции (`stock_sync_web/database.py`).**
1. Добавить кортеж `("YYYY-MM-DD-имя-v1", "_add_имя")` в конец `WEB_MIGRATIONS` (`:503-531`, последняя `2026-12-08-incoming-mail-reply-v1`).
2. Статический метод `_add_имя(conn)` рядом с `_add_offer_actions` (`:624`), логика в доменном модуле (`offer_actions.migrate`).
3. Ветка `if version == "...": return <проверка>` в `_migration_target_is_present` (`:716`). Без неё метод вернёт `False` и миграция пойдёт на каждом старте (`:658-666`).
4. Миграция идемпотентна и проходит внутри `BEGIN IMMEDIATE` (`initialize`, `:628`). Выполняется для СМ ТЕХНО и для каждой БД компании при открытии.
5. CHECK не меняется через `ALTER`. Образец пересборки: `request_notifications.migrate_notice_kinds` (`stock_sync_web/request_notifications.py:113`, ADR 0014): `CREATE ..._next`, копия, `DROP`, `RENAME`, повторная проверка `*_present`.
6. `stock_sync_web/vps_integrity.py:27-42` (`_COMPANY_SCHEMA_COLUMNS`) проверяет только ядро схемы. Новые таблицы туда не вносить.
7. Тесты: `tests/test_web_migration_registry.py` (записи по одному разу, повторный запуск), `tests/test_vps_backup_restore.py`. Перед выпуском: прогон на копии рабочей БД и backup (AGENTS.md).

**Сериализация API.** Единого стиля нет, держать стиль соседей:
- Клиенты, события, напоминания CRM: camelCase, функции `_serialize_crm_client` (`stock_sync_api.py:931`), `_serialize_crm_event` (`:1585`), `_serialize_crm_reminder` (`:1608`; `clientLabel` только если `client_label` есть в строке).
- Заявки, снабжение, очередь `/api/crm/action-queue`, воронка `/api/crm/offer-funnel`: snake_case (`primary_action`, `can_write`, `stuck_count`, `period_basis`).
- КП (`annotate`, `_serialize_commercial_offer`): camelCase (`firstSentAt`, `canWrite`, `closure`, `callback`, `acceptedAt`). Отчёт `manager-activity`: camelCase.
- Новые поля только аддитивные. Старые не переименовывать (`AGENTS.md`).

**Клиентский кэш GET (`sm-techno-web/lib/api.ts`).**
- Кэш (TTL 30 с, `:157`) читает только `requestJson` (`:433`). Ключ: `${companyHeader}:${url}` (`:435`).
- `canCacheGet` (`:191`) возвращает `false` для любой компании, кроме СМ ТЕХНО. Это единственный выключатель для SIRNICE. Рядом `lib/crm-workspace-cache.ts:19-26` и `:30-31` (кэш рабочего пространства, тоже только СМ ТЕХНО).
- `requestJsonWithInit` кэш не читает. Он сбрасывает весь кэш (`invalidateApiCache('data')`, `:498`) после любого не-GET. Через него идут `requestsApi`, `supplyRequest`, `pipelineRequest`, значит их GET не кэшируются.
- `bypassCache: true` стоит на `fetchClientDocuments` (`:1990`) и на банковских/менеджерских GET.
- `fetchCurrentUserDueCrmReminders` (`:1188`) идёт через `requestJson` без `bypassCache`: у СМ ТЕХНО напоминания могут браться из кэша до 30 с.
- Подписка на сброс: `subscribeApiCacheInvalidation` (`:178`), `getApiCacheGeneration`.
- Мутации в `crm-workspace.tsx:484` сбрасывают кэш вручную.

**Время.** Серверные даты заявок — наивная UTC-строка, разбирать только `parseServerDate` (`components/requests/request-status.ts`). Часовой пояс компании — `context.timezone` (Europe/Moscow). Ввод МСК на фронте: `moscowInputToUtc`/`utcToMoscowInput` (`components/crm/mobile/mobile-crm-utils.ts`).

**Подписи статусов и причин** — один модуль: `components/offers/offer-status.ts` (КП, причины закрытия, группы очереди) и `components/requests/request-status.ts` (заявки, снабжение). Копии подписей в экранах не заводить (ADR 0009).

## 2. Почта (R10–R15)

Стек: Roundcube 1.7.7 в `pilot/mail/production/` (`Dockerfile`, `webmail.conf`, `mail.inc.php`, `start.sh`, плагин `crm_mail/{crm_mail.php,bridge.js,*.css}`), compose `compose.mail.yaml`. Мост: `stock_sync_web/mail_bridge.py`, API `stock_sync_web/mail_api.py`, IMAP/SMTP `stock_sync_web/mail_accounts.py`. Frontend: `components/crm/mail-workspace.tsx`, `mail-unread-badge.tsx`, `lib/mail.ts`.

**R10 (кэш статики).**
- `pilot/mail/production/webmail.conf:25`: `Header always set Cache-Control "no-store"` на весь vhost. Статика идёт через `static.php` (`mail.inc.php`: `assets_path = '/webmail/static.php/'`). Alias на `public_html` в `:8-9`. Здоровье контейнера: `compose.mail.yaml:31-36` (GET `/webmail/static.php/plugins/crm_mail/bridge.js`).
- Править: добавить `<LocationMatch "^/webmail/(?:[A-Za-z0-9]{24}/)?static\.php/">` с `Header always set Cache-Control ...`. Rewrite для префикса сессии уже есть в `:5-7`.
- Риск: `bridge.js` несёт блок `lockZoom` (правило масштаба). Если URL без версии (`?s=`), долгий `immutable` оставит старый скрипт в браузерах. Проверить в собранном контейнере, как Roundcube строит URL плагина (не проверено). Безопаснее `max-age` в сутки или неделю.
- Пересборка: `docker compose -f compose.yaml -f compose.mail.yaml build roundcube` (точные имена файлов — `docs/crm-mail-release.md`). Docker в этой сессии не запускался.
- Тестов на Apache-конфиг нет. Прогон: `pilot/mail/production/acceptance/run.py synthetic start` + `npm run test:auth:e2e -- --config ..\pilot\mail\production\acceptance\playwright.config.cjs` (нужен Docker, порты 17480-17482; описание в `docs/crm-mail-release.md`).

**R11 (`imap_cache`/`messages_cache`, решение владельца Q1 «да»).**
- Конфиг: `pilot/mail/production/mail.inc.php` — обычный PHP-файл, переменные вида `$config['ключ'] = значение;`, копируется в образ как `config/config.inc.php` (`Dockerfile:5`). Сейчас там нет `imap_cache`, `messages_cache`, `refresh_interval`. Рядом: `imap_timeout = smtp_timeout = 6`, `session_lifetime = 15` (минуты), `session_storage = 'encrypted'` (свой `encrypted.php`).
- Нужные ключи Roundcube: `$config['imap_cache'] = 'db'; $config['messages_cache'] = true;` плюс `imap_cache_ttl`, `messages_cache_ttl`, `messages_cache_threshold` (имена и значения по умолчанию сверить с `config/defaults.inc.php` в образе, не проверено).
- БД Roundcube: SQLite `/var/roundcube/db/sqlite.db` (`mail.inc.php`: `db_dsnw`). Том `mail_roundcube_state` (`compose.mail.yaml:28`, `volumes:` внизу). `start.sh` при каждом старте делает `bin/initdb.sh --update` и выставляет `0600`. Таблицы кэша создаются штатной схемой Roundcube, отдельной миграции не нужно (проверить после старта).
- Что учесть: заголовки писем лягут в том в открытом виде. Данные остаются после отключения ящика в CRM (`DELETE FROM mail_accounts` не чистит том Roundcube), поэтому TTL короткий. Нагрузка на SQLite: параллельные AJAX-запросы пишут в тот же файл (риск «database is locked», не проверено).
- Объём тома и сам кэш на VPS не проверялись. Backup тома перед выпуском.

**R12 (`/launch` параллельно с `/account`).**
- `mail-workspace.tsx:54` `loadAccount` → `GET /account`; эффект запуска `:108` ждёт `account` и `!loading`; `POST /launch` в `:134`. `loading` снимается в `finally` `loadAccount`.
- Сервер: `mail_bridge.launch` (`mail_bridge.py:308`) сам вернёт 404 «Почтовый ящик не подключён.», если ящика нет. Режим `settings` (`mode !== 'inbox'`) `/launch` не вызывает.
- Обработка 404 в `.catch` (`:166-174`): `isAccessFailure` (`:34`) сейчас сбрасывает `account` и показывает текст ошибки. Для запуска без `/account` нужен отдельный путь «ящика нет» (тексты на `:197-203`).
- Тестов vitest на `MailWorkspace` нет. Покрытие: `tests/e2e/crm-mail-layout.spec.ts` (вёрстка состояния «не подключён»), `tests/crm/mail-api.test.ts`. Нужен новый vitest с моками `/api/mail/*` (образец `tests/settings/request-access-loss.test.tsx`).

**R13 (кэш `/unread`).**
- Backend: `mail_api.py:157-162` → `mail_accounts.read_inbox_status` (`:225`) → `inbox_count` (`:201`): каждый вызов — новое `IMAP4_SSL` + LOGIN + `STATUS INBOX (UNSEEN)`.
- Frontend: `mail-unread-badge.tsx`: таймер 15 с (`:79`), `focus`, `visibilitychange`, событие `MAIL_CHANGED_EVENT`. `BroadcastChannel` раздаёт результат между вкладками, опрашивает каждая вкладка. Бейдж монтируется в `CrmSectionNav` (`components/crm/crm-section-nav.tsx:73`), то есть и на `/crm/mail`.
- Кэш на backend: ключ `(company_id, owner_user_id, account.id, account.revision)`, сбрасывать в обработчиках `POST/PUT/DELETE /account` (`mail_api.py`, выше `:140`). Тест требует `cache-control: no-store` и форму ответа `{status, accountId, count}` (`tests/auth/test_mail_accounts.py:54-56, 139-140, 204`). Ответ 403 для чужого ящика сохранить.
- Параллельный поток: агент входящих логинится сам раз в 15 с (`stock_sync_web/incoming_mail_api.py:35,297`, `incoming_mail_reader.py:76`). Кэш `/unread` его не трогает.
- Тесты: `tests/auth/test_mail_accounts.py`, `sm-techno-web/tests/crm/mail-unread-badge.test.tsx`.

**R14 (lease почты).**
- Хранение: память процесса, `MailBridge.leases` (словарь, ключ — хеш lease, значение — неизменяемый `Grant`, `mail_bridge.py:70-78`). Рестарт backend убивает все lease.
- Срок: фиксированные 1800 с (30 мин) на выдаче в `redeem` (`:140`: `replace(grant, expiry=monotonic() + 1800)`). Ticket живёт 45 с (`issue_ticket`, `:332`). Нигде не продлевается.
- Проверки срока: `live_context` (`:268`), `reply_authorize` (`:179`), `forget` (`:295`, чистит просроченные).
- `/check` (`:147`) → `checked_lease` (`:216`) → `live_account` → `live_context`. Roundcube вызывает его на каждом запросе (`crm_mail.php:98`), `heartbeat` из `bridge.js:167` — каждые 10 с, пока вкладка видима.
- **Ловушка:** `reply_compose` (`:157-161`) и `reply_authorize` (`:179`) сравнивают `self.leases.get(key) != grant`. `Grant` — frozen dataclass, сравнивается по всем полям, включая `expiry`. Если `check` между чтением и сравнением заменит грант с новым `expiry`, ответ получит `denied`. Хранить срок отдельным словарём `leases_expiry[key]` или исключить `expiry` из сравнения (`field(compare=False)`).
- Продление в `checked_lease` после успешной проверки. Верхний предел (абсолютный срок) решить отдельно: сессия CRM (`app_sessions.absolute_expires_at`) проверяется в `require_live_session` (`:240`) и так ограничивает.
- Тесты: `tests/auth/test_mail_bridge.py` (`test_private_single_redemption_and_live_lease` `:29`, `test_open_lease_revalidates_current_company_session` `:53`, `test_ticket_expiry_runtime_configuration_and_body_limits` `:86`). Время подменяют через `monkeypatch` `monotonic`. Добавить тест продления и тест ответа с `reply_authorize` при продлении между вызовами.

**R15 (iframe живёт при переходах).**
- Сейчас `MailScreen mode="inbox"` рендерится страницей `app/(crm-workspace)/crm/mail/page.tsx`; общий layout раздела: `app/(crm-workspace)/layout.tsx` (`AppShell` + `CrmSectionNav`, покрывает `/crm`, `/requests`, `/supply`). `/settings/mail` рендерит `MailScreen mode="settings"` отдельно (`app/settings/mail/page.tsx`).
- iframe: `mail-workspace.tsx:207`, `key={frameAttempt}`, `name=crm-mail-${companyId}`, `sandbox` и `referrerPolicy="no-referrer"` менять нельзя. Состояние `ready` приходит `postMessage` от `bridge.js:168` (`notify('ready')`).
- `bridge.js`: при `document.hidden` скрывает содержимое (`:141,164`) и останавливает heartbeat (`:167`). Скрытие через `display:none` у родителя `document.hidden` не меняет, heartbeat продолжится (это хорошо для lease).
- Смена компании: `auth-provider.tsx:386-404` отзывает почту (`revokeMailBeforeSwitch`) и перезагружает документ. Не ломать.
- Мобильное правило масштаба 100% затрагивает `bridge.js` блок `lockZoom` (`:10-33`) — не менять.

## 3. Звонки, список и карточка клиента (R20–R27)

Все «структурные» элементы — только SIRNICE (`pipelineCompanyId`).

**Файлы и места.**
- Форма итога: `components/crm/call-result-form.tsx` (поля `outcome` select, `comment`, `reason`, `due` datetime-local, `promised`; POST `/api/crm/clients/{id}/calls` через `pipelineRequest`, `lib/crm-pipeline-api.ts`, исходы `callOutcomes`). Состояние локальное, черновика нет. Монтируется: телефон `components/crm/mobile/mobile-client-history.tsx:104` (по `onSaved` закрывает шторку), десктоп `components/crm-workspace.tsx:1654`.
- Автооткрытие итога после звонка: `components/crm/mobile/mobile-client-detail.tsx` — `callResultAfterReturn` `:329`, эффект по `visibilitychange` `:346-355`, установка флага при нажатии «Позвонить» `:415`/`:419`. В списке (`mobile-client-card.tsx:194-209`, `crm-workspace.tsx:1424`, `Contact` `:1409`) флаг не ставится.
- Диалог номеров: `components/crm/crm-client-phone-actions.tsx:25-45` (всегда `Dialog`; внутри `CrmPhoneList`, отметки `phone-statuses`). Номера: `components/crm/crm-client-phones.ts` (`getCrmClientPhones`). Одиночный номер сейчас тоже через диалог.
- Пресеты перезвона: `getReminderPresetValue` в `components/crm/mobile/mobile-client-reminders.tsx:32` (час/вечер/завтра утром/после обеда), `callbackPresets` в `components/crm/action-queue/offer-action-sheets.tsx:111`, `duePresets` в `components/supply/request-chat.tsx:67`. Три копии, общего модуля нет.
- Серверный итог: `stock_sync_web/crm_pipeline.py:93` `save_call`. Пишет `crm_events(kind='call')`, `crm_call_results(event_id, outcome, reason, comment, callback_at, promised_offer)` и при `followUpAt` — новую строку `crm_reminders` (`:116-118`), старые не трогает.
- Напоминания: `crm_reminders` (`database.py:264`: `status` active/completed/cancelled, `completed_at`, `cancelled_at`, `updated_at`; колонки `offer_id`, `result` из `offer_actions.py:44-47`). Переходы: `crm_repository._transition_reminder_for_actor` (`:1260`), `complete_reminder_for_actor` (`:1302`), `cancel_reminder_for_actor` (`:1313`), список `_list_reminders` (`:1178`).
- **Для R22:** закрывать только активные напоминания клиента **без** `offer_id` (`offer_id IS NULL`) и того же исполнителя. Напоминания КП имеют отдельное завершение с результатом (`offer_actions.complete_callback`, ADR 0021) и частичный уникальный индекс `crm_reminders_one_active_per_offer`. Общий список (`_list_reminders`) и список просроченных (`list_due_reminders_for_current_actor`, `:1197`) отдают и перезвоны КП.
- Список клиентов, поиск: `components/crm/crm-client-list-controls.ts:83` `filterAndSortCrmClients`, поиск `includes` по склеенной строке `:105-127`. Вызывается из `crm-workspace.tsx:616` и `components/crm/mobile/mobile-crm-filter-sheet.tsx:80`. Поле поиска телефона: `mobile-crm-search.tsx`, десктоп `crm-workspace.tsx:1245`.
- Следующий клиент: список (`visibleClients`) в `crm-workspace.tsx:616`; открытие `openMobileClient` (`:710`), `openDesktopClient`; возврат к прокрутке `:718-728`. Фон-перезагрузки списка (`:569`, SIRNICE 30 с) меняют порядок: фиксировать снимок id.
- Шапка мобильной карточки: `mobile-client-detail.tsx:372-486` (header `shrink-0`, сетка кнопок `grid-cols-2` `:408`, вкладки `flex-wrap` `:473`, область прокрутки `:511`); для «О клиенте / Обзор» `mobile-client-overview.tsx`. «Ближайшее напоминание» уже рисуется в `mobile-client-card.tsx:174-181` (props `nearestReminder`) — там образец. Данные карточки: `components/crm/use-crm-client-detail.ts:150` (`useCrmClientDetailController`), события `fetchCrmEvents` `:225,244`, все напоминания владельца `fetchCrmReminders` `:220,246`.
- «Последний звонок»: `events` уже в контроллере (`controller.events`, `mobile-client-history.tsx:30`). Исход есть только в `crm_call_results`, в `events.body` он текстом.
- Источник подписи «Клиент #N» в блоке напоминаний: `components/crm/mobile/mobile-reminder-summary.tsx:75`; `_list_reminders` (`crm_repository.py:1178`) не отдаёт `client_label` (в отличие от `list_due_reminders...`). Это же причина расхождения на стенде (audit-layout F10).

**Тесты.**
- Backend: `tests/auth/test_company_crm_pipeline.py` (звонки, сделки, отчёт SIRNICE), `tests/auth/test_company_crm_phone_statuses.py`, `tests/test_crm_reminders_api.py`, `tests/test_crm_api.py`.
- Frontend: `tests/crm/mobile-detail.integration.test.tsx`, `tests/crm/client-list-controls.unit.test.ts`, `tests/crm/crm-workspace-sort-filter.integration.test.tsx`, `tests/crm/mobile-filter-sort.integration.test.tsx`, `tests/crm/workspace-permissions.integration.test.tsx`, `tests/auth/manager-activity.test.tsx`. E2E: `tests/e2e/crm-company-parity.spec.ts`.
- Запуск: см. «Команды».

## 4. КП, очередь, заявки (R30–R39)

**Очередь «Требует действия».**
- Backend: `stock_sync_web/action_queue.py` (`ActionQueue.build` `:196`, `_request_items` `:62`, `_offer_items` `:107`, `_stuck` `:173-177`, `_order`, группы `ACTION_BUCKETS`, лимит `BUCKET_LIMIT` 200, горизонт `QUEUE_HORIZON_DAYS` 30 в Python, `_fresh`). Эндпоинт `GET /api/crm/action-queue` (`stock_sync_api.py:2887`, параметры `bucket`, `responsible_id`, `only_stuck`). Ответ: `items`, `counts` (+`contact_due_urgent`), `stuck_count`, `responsibles`, `can_filter_responsible`, `generated_at`.
- Стадия КП: `offer_actions.offer_stage` (`:134`: closed > accepted > sent > draft). Состояния: `OfferActions.states` (`:411`, читает закрытия, активные согласия, активный и **последний выполненный** перезвон), `callback_for`, `last_completed_for` (`:391`). Вызывают очередь (`action_queue.py:110`), воронка (`offer_funnel.py:137`) и `annotate` (`:443`). Ни очередь, ни воронка `last_callback` не используют.
- Все КП компании: `service.list_commercial_offers_for_user` (`database.py` около `:2805`, без `WHERE` по периоду).
- N+1: `offer_crm_client_id` (`offer_actions.py:201`, вызывается из `action_queue.py:156`; ещё `offer_actions.py:481`). Для КП из 1С открывает соединение через `AssistantRepository.resolve_document_client_id`. Фронт поле `client.id` очереди не читает.
- Frontend: `components/crm/action-queue/{action-queue-panel,action-card,offer-action-sheets,use-action-queue}.tsx|ts`. Подпись и счётчик кнопки «Только просроченные и без шага»: `action-queue-panel.tsx:80-84`; числа групп в «Фильтры» `:63-70` (скрыты по `filtersOpen`). Опрос 30 с `use-action-queue.ts:12,37-40` (каждый тик меняет `revision`, эффект отменяет текущий запрос).
- Карточка: `recordHref` (`action-card.tsx:25`; для заявки `from=crm`, для КП нет), действия `action()` `:72-95`, `canClose` `:93`.
- Шторки (общие для очереди и карточки КП): `MarkSentSheet` `offer-action-sheets.tsx:77`, `CallbackSheet` `:127`, `CompleteCallbackSheet`/`CompleteBody` `:204-208`, `CloseOfferSheet` `:233`. API: `lib/api.ts` около `:1567` (close), `:1623`.
- Согласие: `components/offers/offer-acceptance-panel.tsx`, `acceptance-sheet.tsx` (только на карточке КП). Backend `stock_sync_web/offer_acceptance.py`.

**КП (страницы).**
- Журнал `app/commercial-offers/page.tsx` (сводка `summary` `:70`, таблица, карточки `components/offers/offer-journal-cards.tsx`), карточка `app/commercial-offers/[id]/page.tsx` (хлебная крошка «Журнал КП» `:251`, ссылка на заявку `requestHref` `:267,307`), редактор `app/commercial-offers/new/page.tsx` («Вернуться к заявке» без `from` — `:67`, `:140`, `:381`, `:405`).
- Единый модуль цепочки/стадий: `components/offers/offer-chain.tsx`, `offer-status.ts`.

**Заявки.**
- Блок КП в заявке: `components/requests/request-offers.tsx`, API `request-lines-api.ts:97-99` (`offerStatusLabel` из `sent_at`/`status`), backend `stock_sync_web/request_offers.py:218` `list_offers` (вычисляет `closed` и тут же `pop`-ит `:250`; отдаёт `id, number, status, sent_at, total_amount, line_count, created_at, created_by_name, can_open, mail_reply`). Для стадии нужны аддитивные поля (из `OfferActions.states`).
- Главная кнопка заявки: `managerPrimaryAction` (`components/requests/request-detail.tsx:66-84`); при `offerCount > 0` ветка `offer` пропускается и остаётся `deal` (`:77`). Входы: `offer_count` (`:129`), `hasDeal` (`:149`), вызов `:152`. Блок сделки: `components/requests/request-deal.tsx` (`RequestDeal` `:25`, кнопка «Создать сделку» `:135`, `RequestDealDestination` `:29`); дубль на телефоне — главная кнопка (`managerPrimaryAction`, `kind: 'deal'`) плюс `deal` в `request-detail.tsx:309` (проверить в мобильной ветке `:328-337`).
- `from=crm`/`from=client`: `request-board.tsx:108-109,177-178,341`. Подпись «К ближайшим событиям» зависит от `from=crm`. Имена параметров `/requests` менять нельзя (ADR 0012). Фильтры: `components/requests/use-request-filters.ts` (`setFilters` `:76`, уже читает адрес, покрыто тестом, R39).
- «В работе · у меня» у чужой заявки: `components/requests/request-status.ts:60-69` (`supplyStatus`, `mine = currentUserId !== undefined && assignee_user_id === currentUserId`) вызывают `components/supply/request-chat.tsx:752-756` (`assigneeUserId = supplierUserId` для любого, кто `can_chat`, а не исполнитель заявки; `supplierUserId` только у роли `supplier`, `:387`), `supply-queue.tsx:129`, `supply-workspace.tsx:194` (там `currentUserId={user?.id}`, это корректно). Источник ошибки уточнить воспроизведением: у admin `supplierUserId` пуст.
- Счётчики разделов: `components/crm/use-crm-section-counts.ts` (раздел R60).
- Журнал: сводка (`summary` в `app/commercial-offers/page.tsx:70-`) считает «Отправлено» как `sent|accepted` без `closed`.

**Тесты.**
- Backend: `tests/auth/test_action_queue.py`, `test_offer_actions.py`, `test_offer_acceptance.py`, `test_offer_funnel.py`, `test_request_offers.py`, `test_request_lines.py`, `test_request_deals.py`, `test_request_board.py`, `test_request_supply.py`, `test_request_quote_fixes.py`.
- Frontend: `tests/crm/action-queue.test.tsx`, `offer-status.test.ts`, `offer-acceptance.test.tsx`, `offer-funnel.test.tsx`, `offer-journal-mobile.test.tsx`, `offer-journal-request.test.tsx`, `offer-editor-request.test.tsx`, `request-offers.test.tsx`, `request-detail.test.tsx`, `request-status.test.ts`, `request-filters.test.ts`, `supply-queue.test.tsx`.
- E2E: `tests/e2e/action-queue.spec.ts`, `offer-acceptance.spec.ts`, `offer-funnel.spec.ts`, `request-offer.spec.ts`, `request-board.spec.ts`, `supply-queue.spec.ts`.

## 5. Видимость для владельца (R40–R45)

**R40/R41 (ответственный, автор звонка).**
- Переназначение: `PUT /api/crm/clients/{id}/allocation` и `GET .../allocation` (история) — `stock_sync_api.py:1804,1813`; репозиторий `stock_sync_web/crm_allocation.py:195` `change(actor_id, client_id, manager_user_id, expected_manager_user_id)`; текущий менеджер `current_manager` `:85`; доступ `client_scope` `:64`, `require_client` `:77`, `can_view_company_records` `:60`.
- UI переназначения живёт только в строке «Общей базы»: `components/crm/crm-allocation-actions.tsx` (`QueueClient` `:201`, тип `CrmAllocationQueue` `:11`, загрузка `fetchCrmAllocationQueue` `:35` → `GET /api/crm/queue`, **только admin**, 403 менеджеру, `tests/auth/test_company_crm_allocation.py:36-41`). В карточку список менеджеров надо брать оттуда же или из `CrmWorkspaceClient.workOwners` (`lib/types.ts:197-224`, поле заполняется для основного списка).
- Автор звонка: `_serialize_crm_event` отдаёт `authorUserId` (`stock_sync_api.py:1585`); UI показывает дату и текст (`mobile-client-history.tsx:30-76`, `crm-workspace.tsx:1658`). Имена пользователей отдельным полем не приходят. Для имени расширять сериализатор (аддитивно) или брать из списка менеджеров.
- СМ ТЕХНО: распределения нет (`_crm_allocation` 404), закрепление через `crm_assignments`/вкладки. Решить явно.

**R42 (сводка «менеджер × просрочки»).**
- Источник: `ActionQueue.build` (`action_queue.py:196-`, `responsibles`, `_stuck`, `_offer_items` отдаёт `responsible`, `due_at`, `overdue`, `bucket`), воронка `offer_funnel.py` (`OfferFunnel.build` `:196`, `_offers` `:136`). Отчёт звонков `crm_pipeline.report` (`:209`) уже считает `overdue` напоминаний по менеджеру (`_metrics` `:308`), но только для SIRNICE.
- Эндпоинты `stock_sync_api.py:2872` (воронка), `:2887` (очередь), `:2345` (`manager-activity`). Права: `can_view_admin_data` (admin и наблюдатель). Фильтр «Ответственный» в воронке строится из очереди: `components/admin-dashboard/offer-funnel.tsx:83-91`.
- UI: `/dashboard` — `components/admin-dashboard/dashboard.tsx` (панели `ManagerActivityPanel` `manager-activity.tsx:20`, `OfferFunnel`). Для СМ ТЕХНО `ManagerActivityPanel` работает как `salesOnly` (`companyId === LEGACY_COMPANY_ID`, отчёта звонков нет), воронка и очередь работают в обеих.
- Тесты: `tests/auth/test_action_queue.py`, `test_offer_funnel.py`, `test_admin_dashboard.py`; frontend `tests/crm/offer-funnel.test.tsx`, `tests/auth/manager-activity.test.tsx`, `tests/auth/admin-dashboard.integration.test.tsx`; e2e `offer-funnel.spec.ts`, `admin-dashboard.spec.ts`.

**R43 (закрытие «выиграно», миграция) — полный список мест причин закрытия.**
- Backend:
  - `stock_sync_web/offer_actions.py:21` `CLOSE_REASONS = ("price","deadline","no_part","no_answer","not_fit")`.
  - `offer_actions.py:55` CHECK в `CREATE TABLE IF NOT EXISTS commercial_offer_closures (offer_id PK, reason NOT NULL CHECK(...), note, closed_by_user_id, closed_by_name, closed_at)` внутри `_SCHEMA`. Это единственное место CHECK, миграций-пересборок нет. Таблица создаётся при первой миграции `2026-12-06-offer-actions-v1`.
  - `offer_actions.py:585` проверка `reason not in CLOSE_REASONS` в `OfferActions.close` (`:584`), ответы 422 `REASON_REQUIRED`. `reopen` (`:~612`) удаляет запись закрытия. Закрытие отменяет активный перезвон этого КП (`UPDATE crm_reminders ... WHERE offer_id=?`).
  - `stock_sync_web/offer_funnel.py:21` импорт `CLOSE_REASONS`, `:28-29` `LOSS_LABELS`, `:208` проверка параметра `reason`, `:325-328` разбивка «Причины потери» (`LOSS_LABELS[key]` — KeyError для новой причины, если не добавить).
  - Эндпоинты: `POST /api/commercial-offers/{id}/close|reopen` (`stock_sync_api.py:2826,2836`), воронка `:2872`.
  - Удаление КП с согласием блокируется (`CommercialOfferDeleteBlocked`, `database.py:497`).
- Frontend:
  - `lib/types.ts:409` `CloseReason`, `:509`, `:524` `OfferClosure`; `lib/api.ts:1567` (payload close), `:1623` (воронка `reason`).
  - `components/offers/offer-status.ts:8-16` `CLOSE_REASON_LABELS`, `CLOSE_REASONS` (порядок кнопок = порядок ключей), `reasonLabel` `:53`.
  - Шторка `components/crm/action-queue/offer-action-sheets.tsx:233-260` (`CloseOfferSheet`, чипы по `CLOSE_REASONS`).
  - Карточка КП `app/commercial-offers/[id]/page.tsx:185` (подпись закрытия), `components/admin-dashboard/offer-funnel.tsx:57,132,247` (`row.key as CloseReason`).
  - Тест перечисления: `tests/crm/offer-status.test.ts:59-61`. Backend: `tests/auth/test_offer_actions.py`, `test_offer_funnel.py`, `test_action_queue.py`.
- Как воронка считает закрытия: `offer_funnel.py:316-338` — для каждой цепочки берутся КП с `closure` и `closedAt` в периоде, берётся последнее закрытое (`max` по `closedAt, id`), `mine(created_by_user_id)`, группировка по `reason`. «Причины потери» = все такие цепочки, включая согласованные до закрытия. Стадия `closed` перекрывает `accepted` (`offer_stage`), поэтому в «Отправленные КП» и «Без следующего шага» (`idle`, `:300-312`) закрытая цепочка не попадает. Метрики перечислены в `METRIC_IDS` (`:23-26`), `LABELS`, `BASIS`, `SOURCES` (`:29-60`); новая метрика «Согласовано» требует записей во всех четырёх, в `FunnelMetricId` (`lib/types.ts:477`), в `lists[...]` и в UI `offer-funnel.tsx` (карточка рисуется по `data.metrics`).
- Миграция: пересборка `commercial_offer_closures` с расширенным CHECK по образцу `migrate_notice_kinds` (`request_notifications.py:113`): таблица ссылается на `commercial_offers` (FK, `ON DELETE CASCADE`), на неё никто не ссылается. Новая версия в `WEB_MIGRATIONS` + ветка в `_migration_target_is_present` (проверка: текст CHECK в `sqlite_master.sql` содержит новое значение). Одновременно обновить `_SCHEMA` в `offer_actions.py`, чтобы чистые БД создавались сразу с новым CHECK. Тестировать: чистая БД, БД со старым CHECK и данными, повторный запуск.
- Ограничения домена: ADR 0022 (согласие отдельной записью, закрытое КП не в очереди), ADR 0025 (счёт не создаётся). Подпись и условия показа («только для КП в стадии accepted») решить в спецификации; сервер должен сам проверять стадию, а не только UI.

**R44 (метрика «Согласовано»).** Данные: `accepted_at` в `_offers` (`offer_funnel.py:136-158`), сумма — `total_amount` последнего КП цепочки. Образец метрики: «Отправленные КП» `:262-272` (цепочки, `_chain_item`, `_metric(count, total)`).

**R45 («последний контакт» в списке клиентов).**
- Список: `GET /api/crm/clients` (`stock_sync_api.py:1818-1875`) → `_serialize_crm_client` (`:931`). Поля `lastCallAt` нет ни там, ни в `CrmWorkspaceClient` (`lib/types.ts:197`). События — `crm_events` (`kind='call'`, у СМ ТЕХНО — текстовые итоги тоже `call`).
- Колонки: десктоп `ClientList`/`ClientTableRow` (`crm-workspace.tsx:1323`, `:1364` заголовки, `:1372`), карточки `ClientCard` `:1378`, телефон `mobile-client-card.tsx`. Тест строк таблицы: `tests/crm/crm-workspace-sort-filter.integration.test.tsx` (после d993cb8 проверяет ответственного в строках).
- Вычисление одним запросом `MAX(created_at)` по списку id, по образцу `list_contacts_for_client_ids_for_actor` (`crm_repository.py:1082`) и `list_company_workspace_metadata` (`:580`). Доступ — `client_scope`.

## 6. Компании и доступ (R50–R54)

**R50 (последняя компания).**
- `lib/company-context.ts:40-63` `resolveTabCompany`: порядок `?companyId=` → «записные» маршруты СМ ТЕХНО (`recordParameters`) → `sessionStorage['sm-techno-active-company:{userId}']` → `items[0]` (СМ ТЕХНО первая: сортировка `company_context.py:216` `list_for_user`). `rememberTabCompany` `:65` пишет только в `sessionStorage`.
- Вызов: `components/auth-provider.tsx:116-125` (`loadCompanies`), запись `rememberCompany` `:88,133,393`. Отзыв почты при смене `:126-131` (срабатывает, если `previousCompany` из памяти отличается от выбранной; при запасном варианте из `localStorage` на новой вкладке `previousCompany` пуст, отзыва не будет).
- Ключ `localStorage` — на пользователя; значение проверять по `items` (доступ мог пропасть). Чистить при выходе (`clearCurrentUserSessionData`, `lib/storage.ts:279`).
- Тесты: `tests/auth/auth-provider.integration.test.tsx` (выбор компании, смена), `tests/e2e/manager-company-switcher.spec.ts`, `manager-company-access.spec.ts`.

**R51 (название компании).**
- Шапка: `app-shell.tsx:169-173` (`companyWordmark`, только `!company.isLegacy`), мобильная шапка сворачивается (`useCollapsingCrmHeader`, `:379-417`, порог 96 px). `document.title`: статичный `app/layout.tsx:11-13`, `app/manifest.ts`. `AppMeta.appTitle` (`lib/types.ts:67`, backend `stock_sync_api.py:1164`) фронт не использует. Заголовок можно ставить на клиенте из `company.name`, API менять не нужно.
- Тесты: `tests/auth/mobile-navigation.integration.test.tsx`, `desktop-sidebar-menu.integration.test.tsx`, `tests/e2e/crm-section-navigation.spec.ts`, `sidebar-single-group.spec.ts`.

**R52 (напоминания).**
- `components/app-shell.tsx:81-116`: `seenReminderRevisions = useRef(new Set())` внутри `AppShell`. Каждая страница вне `(crm-workspace)` оборачивается в свой `AppShell`, при переходе набор теряется (рядом по той же причине существует модульная `menuStateSnapshot` `:52`). Заготовка тоста: `title: 'Напоминание'`, описание `clientLabel · дата`, кнопка «Открыть CRM» → `/crm` без клиента. Интервал 60 с, плюс `focus` и `visibilitychange`.
- Данные: `fetchCurrentUserDueCrmReminders` (`lib/api.ts:1188`) → `GET /api/crm/reminders/due` → `list_due_reminders_for_current_actor` (`crm_repository.py:1197`; отдаёт и перезвоны КП; `client_label = COALESCE(document_name, name)`).
- Ревизия `${id}:${updatedAt}`. Для хранения между перемонтированиями — модульная переменная или `sessionStorage` по ключу `companyId:userId`. Название компании — `useAuth().company.name`.
- Тесты: нет прямого. `tests/auth/role-gates.integration.test.tsx` задевает напоминания (наблюдатель не опрашивает).

**R53 (переключатель компании, решение Q3 «да»).**
- Состояние: `useAuth()` отдаёт `company`, `companies`, `selectCompany` (`auth-provider.tsx:384-405`). Выбор делает полную перезагрузку (`window.location.assign`) и сначала шлёт отменяемое событие `COMPANY_SWITCH_REQUEST` (слушает `use-settings-dirty-state.ts:113`).
- Готовые образцы: `SupplierCompanySwitch` (`app-shell.tsx:503`, нативный `<select>`, только для снабженца), `components/settings/company-switcher.tsx` (настройки), `/manager` (`manager-workspace.tsx:74`), почта (`mail-workspace.tsx:25`).
- Места вставки: мобильное меню `components/mobile/mobile-more-menu.tsx` (проп `groups`, `displayName`, `roleLabel`, `logout`), боковая панель `app-shell.tsx:232-234`, CRM-навигация `components/crm/crm-section-nav.tsx`. Глобальную структуру навигации не менять (`Договорились`: AppShell/sidebar сохраняются), добавлять элемент, а не перестраивать.
- Тесты: `tests/auth/mobile-navigation.integration.test.tsx`, `desktop-sidebar-menu.integration.test.tsx`, `tests/e2e/manager-company-switcher.spec.ts`.

**R54 (меню SIRNICE без разделов 1С).**
- Список разделов: `components/navigation/app-navigation.tsx:21-` (`navigationGroups`, тип `AppNavItem` `:3-13` с флагами `adminOnly`, `requiresWrite`, `supplyBoard`). Фильтр: `app-shell.tsx:118-134` (`visibleNavGroups`, не знает `capabilities.onec`). Мобильные меню получают тот же отфильтрованный список (`:174`, `:360`).
- Что именно в SIRNICE не работает, не проверено. Явно закрыты `_require_onec` лишь 8 маршрутов (раздел 1). «Работа с прайсом» в SIRNICE работает как каталог (`companyCatalog`, `work-with-price/page.tsx:129`), «Документы» работают на данных компании (раздел R80). Перед скрытием проверить каждый раздел (`/work-with-invoice`, `/orders`, `/references`, `/clients`, `/documents`, `/documents/journal`) на синтетической SIRNICE и согласовать список.
- Для проверки паритета есть `tests/e2e/crm-company-parity.spec.ts`.

## 7. Фон и скорость (R60–R66)

- **R60.** `components/crm/use-crm-section-counts.ts:17-86`: эффект с зависимостью `pathname` (`:78`) перезапускается на каждом переходе; `requestsApi('?mine=1')` (`:49`) и `supplyRequest('/api/supply')` (`:56`) тянут списки и считают на клиенте (`answer_unread`, `supply_status in (pending, claimed)`). Счётчика на сервере нет: это новый эндпоинт, отдельный план. Подписчик один — `CrmSectionNav` (`:32`). Дубль: главная CRM читает `?mine=true` (`mobile-crm-home.tsx:87`), список заявок — `use-request-data.ts` (опрос 15 с, ревизии `listRevision`). Тесты: `tests/crm/crm-section-nav.test.tsx`, `requests-start.test.tsx`.
- **R61.** Раздел 4 (`states`, `with_last`, предфильтр SQL). Сигнатуру `states(conn, offer_ids)` вызывают три места: оставить значение по умолчанию, добавить `with_last: bool = True`. Тесты очереди и воронки сравнивают ответы: `tests/auth/test_action_queue.py`, `test_offer_funnel.py`, `test_offer_actions.py`.
- **R62.** `stock_sync_api.py:1818-1875`, ветка `else` (`:1859-1866`) вызывает на каждого клиента `get_assignment_for_actor` (`crm_repository.py:1024`), `get_tab_for_actor` (`:404`), `get_card_version_for_actor` (`:649`, **пишет** `crm_sync_state` через `_ensure_card_version` для владельца), `get_row_preference_for_actor` (`:1421`), `get_primary_row_preference_for_actor` (`:1577`). Эталон формата: пакетная ветка `list_company_workspace_metadata` (`:580`) и `_serialize_crm_client`. JSON должен совпасть байт в байт для СМ ТЕХНО: писать тест на идентичность старой и новой ветки (образец данных `tests/test_crm_api.py`, `tests/test_legacy_client_privacy.py`, `tests/test_crm_allocation.py`). Права и «чужая CRM» (`_require_owner_access`, `_require_personal_access`, `is_observer_reader`) сохранить.
- **R63.** `auth-provider.tsx:166-191` (`bootstrapSession`): `bootstrapAuthSession` (`lib/auth-session.ts:14`, `fetchCurrentUser`, при 401/0 `resetSession`) и затем `loadCompanies(savedSession.user.id, isCurrent)` (`:106`). `userId` для выбора компании берётся из сохранённой сессии, второй запрос от первого не зависит. Параллелить через `Promise.all` с общим `isCurrent`; при 401 `resetSession` увеличивает `sessionRevisionRef`, и результат `loadCompanies` отбрасывается. Тесты: `tests/auth/auth-provider.integration.test.tsx`, `api-session.integration.test.ts`.
- **R64.** Опросы без проверки `document.visibilityState`: напоминания `app-shell.tsx:105`, очередь `use-action-queue.ts:37-40` (интервал без `busy`-защиты). Образец проверки: `use-crm-section-counts.ts:44` (`active` + `visibilityState`), `mail-unread-badge.tsx:28`. Таймеры остальных опросов — таблица в `audit-companies-access.md`.
- **R65.** `app/api/[...path]/route.ts`: основная ветка `fetch(targetUrl, {...})` (около `:146`) без `signal` и тайм-аута; потоковая `streamNative` (`:46`) передаёт `request.signal`. Исключения для долгих операций: `CRM_SYNC_TIMEOUT_MS` 90 с на клиенте (`lib/api.ts:64`), выгрузки, загрузки. Тесты: `tests/node-api-proxy.test.mjs`, `shortcut-streaming-proxy.test.mjs`, `incoming-mail-proxy.test.mjs` (запуск `node --test tests/*.test.mjs`, раздел «Команды»).
- **R66.** Выключатели кэша: `lib/api.ts:191` `canCacheGet`, `lib/crm-workspace-cache.ts:19,30`. Причина — свежесть назначений SIRNICE (коммит `d44660e`). Инвалидация: `invalidateApiCache('data')` после любого не-GET через `requestJsonWithInit`; мутации, идущие мимо него, кэш не сбрасывают (нужно проверить `fetchWithRetry` напрямую). Точечная инвалидация = ключи по префиксу URL. Кэш читает только `requestJson`: поэтому включать для SIRNICE стоит по спискам из `fetch*` (справочники, `/api/meta`), а не для `/api/crm/clients` с 30-секундным опросом. Тесты: `tests/auth/api-session.integration.test.ts`, `tests/crm/crm-workspace-sort-filter.integration.test.tsx`.
- На сервере для SIRNICE каждый запрос дополнительно делает `verify_company_database` и `_reconcile_projected_members` (`company_context.py:139-146`, `:291-307`): это безопасность, менять только после решения владельца и замера (в R60–R66 не входит).

## 8. Вёрстка (R70–R75)

Ширины проверки: 390 (телефон), 768, 1280, 1600. Правила `AGENTS.md`: масштаб 100%, шрифт полей ≥ 16 px.

- **R70.** `app/glassy.css:65-68` (`.app-crm-sheet-header { background: var(--glass-control) }`) перебивает непрозрачный `bg-[#F7F9FC]` в `components/crm/mobile/mobile-sheets.tsx:68` (`sticky top-0 z-10 -mx-4`). Все шторки на `MobileSheet`. Тест: `tests/e2e/glassy-theme.spec.ts`.
- **R71.** `components/crm-workspace.tsx:1243` (`flex flex-col gap-2 md:flex-row` без `flex-wrap`, элементы `:1244-1256`, «Синхронизация» только у СМ ТЕХНО). Страница шире экрана на 12 px при 768. Тесты: `tests/crm/crm-workspace-sort-filter.integration.test.tsx`.
- **R72.** `app/commercial-offers/page.tsx:33-45` (`OFFERS_TABLE_COLUMNS`, 11 колонок, сумма 1760), хук `useResizableColumns("sm-techno-commercial-offers-table-widths-v3", ...)` (`:61-64`, `components/resizable-table.tsx:145`). Ширины сохраняются в `localStorage`: при смене состава или ширин колонок поднять суффикс ключа (`-v4`), иначе старые значения пользователей перекроют новые. Контейнер `overflow-auto` `:207`, статус `:261`. Тесты: `tests/crm/offer-journal-mobile.test.tsx`, `offer-journal-request.test.tsx`.
- **R73.** `components/ui/toast.tsx:32` (`fixed inset-x-4 bottom-4 z-50`), источник — `app-shell.tsx:92-99` (по тосту на напоминание). Нижнее меню: `components/mobile/mobile-bottom-nav.tsx`; FAB «Новая заявка»: `components/crm/crm-fab.tsx`.
- **R74.** `components/admin-dashboard/dashboard.module.css:10` (`.rows{max-height:270px;overflow:auto}`), список в `dashboard.tsx:145`. Тесты: `tests/e2e/manager-dashboard-layout.spec.ts`, `admin-dashboard.spec.ts`, `tests/auth/admin-dashboard.integration.test.tsx`.
- **R75.** `app/crm-surfaces.css:92-93` (`.crm-layout .crm-section-link { min-height: 34px }`), `app-action-button--xs` (`app/commercial-offers/new/page.tsx:381-394,586`, журнал `page.tsx:270-285`, `app/clients/page.tsx:601`), `h-9` в шторке «Новая вкладка», кнопки периодов `/dashboard`, `size-9` у ссылки Telegram. Тест политики касаний: `tests/e2e/manager-app-touch-policy.spec.ts`.
- Общие тесты ширин: Playwright-проекты `chromium-390`, `chromium-1280`, `chromium-1600` (`playwright.auth.config.ts`), `webkit-iphone` только для четырёх спеков (`action-queue`, `crm-mail-layout`, `offer-acceptance`, `offer-funnel`).

## 9. R80 — документы клиента SIRNICE

**Вывод: утечка невозможна. Расхождение на стенде вызвано тестовой фикстурой, а не кодом.**

Цепочка для `GET /api/crm/clients/{id}/documents`:
1. `stock_sync_api.py:3037-3043` → `_document_assistant()` (`:2939`) = `DocumentAssistantService(_company_service())`.
2. `_company_service()` (`:785`) = `context.service` из `X-Company-Id` (`_get_company_context` `:773`, `_resolve_company_context` `:726`). Для SIRNICE это сервис со своей БД (`company_context.py:128-137`, `<data>/companies/<id>/stock_sync.db`, `onec_enabled=False`).
3. `DocumentAssistantService.list_documents` (`stock_sync_web/assistant_service.py:754`): `AssistantRepository(service.db)` читает `crm_clients`, `documents`, `client_document_assets` **той же БД компании** (`assistant_repository.py:95` `get_client_display`: `document_name or full_name or name`; `:113` `list_client_documents`; `:148` `list_client_assets`). Хранилище файлов — `service.document_storage_dir/'client_assets'` компании.
4. ID — это `crm_clients.id` внутри БД компании. Таблиц, общих между СМ ТЕХНО и SIRNICE, в этой цепочке нет. Документы у SIRNICE есть (договоры, спецификации, вложения); раздел «Документы» в карточке работает на его данных.
5. Доступ для SIRNICE: `_require_assigned_client` (`assistant_service.py:102`) при `onec_enabled=False` вызывает `CrmAllocationRepository.require_client` (клиент должен быть закреплён за менеджером; админ видит всё).

Доказательство (выполнено 2026-12-10, одноразовый тест в `scratchpad`, в репозиторий не добавлялся): `GET /documents` для id 1, 2, 3 с `X-Company-Id` СМ ТЕХНО и SIRNICE. Клиенты СМ ТЕХНО `CMT-A/B/C`, SIRNICE `SRN-A/B`. Результат: СМ ТЕХНО 200 «CMT-A», «CMT-B», «CMT-C»; SIRNICE 200 «SRN-A», «SRN-B», для id 3 (нет в SIRNICE) — 403. Файлы БД разные.

Причина наблюдения на стенде: `tests/support/run_auth_backend.py:93-94` вызывает `install_document_browser_fixture`, которая в `tests/support/client_documents_e2e.py:51-52` подменяет глобальную `api._document_assistant = lambda: assistant` на сервис СМ ТЕХНО (`api.SERVICE`). На этом стенде ответ `/documents` **всегда** из СМ ТЕХНО, для любой компании. Это объясняет «то же имя клиента» (audit-layout F9, id 3 → «Клиент СМ ТЕХНО E2E»). Продакшн-код такой подмены не содержит.

«Путаница ID внутри одной БД» тоже не подтверждена: единственное место сопоставления — `list_client_documents` по `linked_counterparty_id` (только для `client_source='onec'`, у SIRNICE нет).

Что делать в сборке:
- Предложение P9 из `audit-layout.md` («скрыть вкладку Документы у SIRNICE») снять: оно прячет рабочий раздел из-за артефакта стенда.
- Добавить регрессионный pytest: два клиента с разными именами в обеих БД, `GET /documents` с `X-Company-Id` каждой компании (форма — `tests/auth/test_company_crm_allocation.py:5-30`) и проверка, что имена и документы не пересекаются. Существующий тест того же файла (`:50-58`) уже проверяет только 403 для не-закреплённого менеджера.
- Если нужен e2e на документы SIRNICE, фикстуру надо сделать зависимой от компании (сейчас она ломает все компании).
- Чужой `asset_id`: `GET /api/document-assets/{id}/download` ищет в БД компании запроса. Номера активов у компаний пересекаются, это безопасно.

## 10. Команды

Рабочая папка — worktree. `.venv` нет: Python из основного checkout, импорт идёт из worktree (проверено: `stock_sync_web.__file__` указывает на worktree). `sm-techno-web/node_modules` — junction на основной checkout.

| Что | Команда | Результат 2026-12-10 |
|---|---|---|
| Backend, один или несколько файлов | `D:/codex/sm-techno-app/.venv/Scripts/python.exe -m pytest tests/auth/test_offer_funnel.py tests/auth/test_action_queue.py tests/test_web_migration_registry.py -q --strict-markers` (из корня worktree) | 16 passed, 33 с |
| Backend `tests/auth` целиком | та же команда с `tests/auth` | не запускалось (долго) |
| Backend остальное | `... -m pytest tests -q --strict-markers` | не запускалось; два известных сбоя Windows (`os.geteuid`, `tarfile`), редкий `test_shortcut_streaming` |
| Frontend vitest (подмножество) | `cd sm-techno-web; npx vitest run --config vitest.auth.config.ts tests/crm/offer-status.test.ts tests/crm/action-queue.test.tsx tests/crm/mail-unread-badge.test.tsx` | 3 файла, 44 теста, 8 с |
| Frontend vitest (`request-filters`) | `npx vitest run --config vitest.auth.config.ts tests/crm/request-filters.test.ts` | 6 passed |
| Все vitest auth/crm/stock | `npm run test:auth` | не запускалось |
| Настройки | `npm run test:settings` | не запускалось |
| node-тесты прокси | `node --test tests/*.test.mjs` | не запускалось (CI запускает) |
| Typecheck | `cd sm-techno-web; npx tsc --noEmit --incremental false` | exit 0, 28 с |
| Lint (как в CI) | `npm run lint:ci` | PASS, baseline 28 записей, 14 с |
| Build | `npx next build --webpack` | успешно, 38 с |
| Build без `--webpack` | `npm run build` | **падает:** Turbopack не находит `next/package.json` через junction |
| Dev | `npx next dev --webpack --hostname 127.0.0.1 --port 13000` | не запускался; по аудиту `audit-layout.md` работает |
| E2E | `$env:SM_TECHNO_TEST_PYTHON='D:\codex\sm-techno-app\.venv\Scripts\python.exe'; npm run test:auth:e2e -- --project=chromium-390 --project=chromium-1600 tests/e2e/supply-queue.spec.ts` | не запускалось |

Что учесть:
- `playwright.auth.config.ts` стартует frontend командой `npm run dev` (Turbopack): в worktree e2e не поднимется. Нужна временная неотслеживаемая копия конфига с `npm run dev -- --webpack --hostname ...` (не коммитить; проверка не выполнялась). Порты 18000 и 13000 должны быть свободны.
- Установленный в `node_modules` Next: 16.4.3 (вывод сборки), в `package.json` указан 16.4.5. Расхождение в основном checkout, не в worktree.
- После любого `next dev|build|test:auth:e2e`: `git checkout -- sm-techno-web/AGENTS.md sm-techno-web/next-env.d.ts`, затем `git status`. Я это выполнил, статус вернулся к исходному (изменения только в `.autopilot`, не мои). Каталог `sm-techno-web/.next` игнорируется git.
- Почтовая приёмка (`pilot/mail/production/acceptance/run.py`) требует Docker и фиксированные порты 17480-17482. Не запускалась.
- Лимит «не передавать рабочие настройки 1С»: e2e-раннер (`tests/support/run-isolated-playwright.mjs`) отдаёт процессам только allowlist окружения.
