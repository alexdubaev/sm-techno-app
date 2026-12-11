# Границы и правила сборки

Читать первым. Затем `notes.md` (имена и места в коде) и аудит своего участка (`audit-*.md`).

## Правила проекта

- Корневой `AGENTS.md` обязателен целиком: мобильный масштаб 100% на всех экранах, включая почту; наименование для документов (`document_name`/`full_name`); не менять API-контракты, схему, миграции, 1С сверх того, что прямо разрешено ниже; `next dev`/`next build` переписывают `sm-techno-web/AGENTS.md` и `next-env.d.ts` — вернуть через `git checkout --`.
- Ограничение владельца: «не изменяя глобальный интерфейс» — переставлять кнопки, логику, подписи и порядок можно; новые разделы навигации, перерисовка AppShell/sidebar/нижнего меню — нельзя.
- Разрешённые изменения контракта (решения владельца 2026-12-10): одна миграция — новая причина закрытия КП «Выиграно / счёт выставлен» (R43); аддитивные поля: сводка «менеджер × просрочки» (R42), «последний контакт» в списке клиентов (R45); аддитивные поля для R33 (стадия КП в заявке) и R41 (автор звонка), если без них нельзя. Существующие поля и URL не меняются.
- Одинаковый интерфейс у СМ ТЕХНО и SIRNICE: каждое изменение проверяется в обеих компаниях.

### Договорились — дословно из PROGRESS.md

- «Глобально запрети зум в моём приложении». Правило для мобильной CRM и встроенных документов закреплено в корневом `AGENTS.md`.
- Почтовый агент включается администратором по пользователю и компании, только на выбранный ящик и для новых писем. Ответ с КП подтверждает менеджер, в историю попадает подтверждённая SMTP-операция. Excel со строками проверяется перед применением, связь с позицией по ID.
- Для первого этапа общей CRM выбраны A «Следующее действие» и M1 «Командная сводка». Обычный вход открывает главную CRM, отдельный «Обзор» сохранён. Полная очередь находится на главной, старые ссылки сохраняют фильтры. У СМ ТЕХНО сводка показывает доступные продажи по сотрудникам, отдельные показатели CRM без источника помечаются явно.
- «Стекло»: общий радиус 12 px, один компонент экранных таблиц, широкая таблица прокручивается внутри блока. Темы переключаются на устройстве, по умолчанию стекло.
- На /dashboard: компактный toolbar, уменьшенный chart и manager list. AppShell/sidebar/navigation сохраняются. Импорт и история только в общем обзоре, заголовок «Обзор компании» не возвращать.
- AGENTS.md и CONTEXT.md принадлежат владельцу: AGENTS.md не меняется, в CONTEXT.md только дописываются новые термины. Обязательные release guards сохраняются.
- У СМ ТЕХНО и SIRNICE одинаковый интерфейс и разные данные. Заявки работают без Telegram. Сделка и передача в снабжение — отдельные действия. «Заказы» в CRM — это «Заявки» и «Снабжение», а не заказы 1С.
- Телефон: список по срочности, переключатель «Список / Доска». «Мои» по умолчанию у менеджера, у admin и наблюдателя «Все».
- Нумерация: «старые документы и CMT/SRN не перенумеровывать».
- КП: «Один существующий журнал КП, не дубль»; «сохранение КП не означает отправку клиенту»; «Не вводи автоматическую отправку клиентам»; «не путай закупочную и продажную цену»; «не обещай наличие автоматически и не списывай остаток».
- Очередь «Требует действия»: «Последние 30 дней» — КП и ответы снабжения не старше 30 дней; записи с активным перезвоном или согласием видны всегда; старое остаётся в журнале (2026-12-06, ADR 0024).
- Оплату без достоверного источника показывать как «не сверено», поступления не симулировать (ADR 0023).


## Границы, решённые в спецификации

Имена новых модулей и полей зафиксированы здесь. Тикет, который их создаёт, делает их ровно такими; тикеты, которые ими пользуются, не заводят свои копии.

**B1. Пресеты времени перезвона** — новый модуль `sm-techno-web/components/crm/reminder-presets.ts`.
- Владеет списком пресетов и расчётом времени по МСК.
- Экспортирует: `type ReminderPresetKey = 'hour' | 'evening' | 'tomorrowMorning' | 'tomorrowAfternoon'`; `REMINDER_PRESETS: { key: ReminderPresetKey; label: string }[]` с подписями «Через 1 час», «Сегодня вечером», «Завтра утром», «Завтра после обеда»; `reminderPresetDueAt(key, now: Date): string` — UTC ISO. «Своё время» — не пресет, а ручной ввод в форме.
- Заменяет три копии: `getReminderPresetValue` (`mobile-client-reminders.tsx`), `callbackPresets` (`offer-action-sheets.tsx`), `duePresets` (`request-chat.tsx` — срок ответа снабжения, остаётся своим, если смысл другой; решает тикет и пишет в отчёт).

**B2. Возврат из звонка** — новый хук `sm-techno-web/components/crm/use-call-return.ts`.
- Экспортирует: `markCallStarted(companyId: string, clientId: number): void` и `useCallReturn(companyId, onReturn: (clientId: number) => void): void`. Хранит ожидание в `sessionStorage` по ключу `crm-call-pending:{companyId}` с меткой времени (действительно 30 мин). Срабатывает по `visibilitychange` (телефон) и `focus` окна (десктоп), один раз.
- Все кнопки «Позвонить» (список, карточка, мобильная карточка списка, десктоп) вызывают `markCallStarted`; экран CRM вызывает `useCallReturn` и открывает итог клиента.

**B3. Черновик итога звонка** — `sessionStorage` ключ `crm-call-draft:{companyId}:{clientId}`, JSON полей формы; очищается после успешного сохранения.

**B4. Снимок соседних клиентов** — `crm-workspace.tsx` фиксирует массив id видимого списка при открытии карточки; «Сохранить и следующий» и стрелки работают по нему.

**B5. Серверное правило итога звонка (R22)** — `stock_sync_web/crm_pipeline.py` `save_call`: в той же транзакции переводит в `completed` активные `crm_reminders` этого `crm_client_id` и `owner_user_id = manager_id`, у которых `offer_id IS NULL` и `due_at <= конец текущих суток МСК`; при заданном `followUpAt` также переводит в `cancelled` остальные активные такие напоминания и создаёт одно новое. Ответ эндпоинта не меняется.

**B6. Аддитивные поля API** (существующие поля не трогать):
- `GET /api/crm/clients` (оба пути, СМ ТЕХНО и SIRNICE), каждый клиент: `lastContactAt: string | null` (UTC, последний `crm_events.kind='call'`), `lastContactOutcome: string | null` (ключ исхода из `crm_call_results`, у СМ ТЕХНО всегда null). Тип `CrmWorkspaceClient` в `lib/types.ts`.
- События CRM (`_serialize_crm_event`): `authorName: string | null`.
- `GET` блока КП заявки (`request_offers.list_offers`): `stage: 'draft' | 'sent' | 'accepted' | 'closed'`, `closure_reason: string | null` (snake_case как соседи).
- `GET /api/crm/action-queue`: `by_responsible` — только при `can_view_admin_data`, иначе поле отсутствует; элементы `{ user_id, name, overdue_callbacks, sent_without_contact, answers_without_offer, offers_in_work }`.
- Воронка: метрика `accepted` («Согласовано») в `METRIC_IDS`, `LABELS`, `BASIS`, `SOURCES`, `FunnelMetricId`.

**B7. Причина закрытия `won`** — миграция `2026-12-11-offer-close-won-v1` пересобирает `commercial_offer_closures` с CHECK, включающим `won`; ветка в `_migration_target_is_present` проверяет текст CHECK; `_SCHEMA` в `offer_actions.py` обновляется. `CLOSE_REASONS` дополняется `won` последним; `OfferActions.close` принимает `won` только при стадии `accepted` (иначе 422 с текстом «Выиграно можно отметить только для согласованного КП»). Воронка: `won` не входит в «Причины потери»; `LOSS_LABELS` не получает `won`. Фронт: `CloseReason`, `CLOSE_REASON_LABELS`, шторка закрытия показывает `won` только для согласованного КП.

**B8. Компания вкладки** — `lib/company-context.ts`: `rememberTabCompany` пишет также `localStorage['sm-techno-last-company:{userId}']`; `resolveTabCompany` берёт его после sessionStorage и до `items[0]`, только если компания есть в `items`. Очистка при выходе в `clearCurrentUserSessionData`.

**B9. Показанные напоминания** — модульное хранилище в `app-shell.tsx` (или `sessionStorage` `crm-seen-reminders:{companyId}:{userId}`), переживает перемонтирование `AppShell`.

**B10. Почта** — 
- Backend `stock_sync_web/mail_api.py`: кэш ответа `/unread` в памяти процесса на 30 с по id ящика; сбрасывается при смене/отключении ящика.
- `stock_sync_web/mail_bridge.py`: срок lease хранится отдельно от гранта (сравнение гранта в reply-compose/reply-authorize не должно зависеть от срока); успешный `/check` продлевает срок до «сейчас + 30 мин».
- Frontend: живой контейнер почты принадлежит layout `app/(crm-workspace)/layout` (или провайдеру в нём); `mail-workspace.tsx` рисует его на `/crm/mail` и скрывает на других маршрутах CRM, не размонтируя. При смене компании/выходе — размонтируется.
- Roundcube: `webmail.conf` — отдельный `Cache-Control` только для `static.php/`; срок `max-age=604800` (неделя), если URL плагинов без версии, иначе год `immutable` — решает тикет по факту и пишет в отчёт. `mail.inc.php` — `imap_cache='db'`, `messages_cache=true`, `imap_cache_ttl`/`messages_cache_ttl` = '10d'.

**B11. Кэш GET** — `lib/api.ts`: `canCacheGet` разрешает SIRNICE, кроме путей назначения и распределения (`/api/crm/queue`, `/allocation`, `/distribution`) и `/api/auth/`; `invalidateApiCache` получает необязательный префикс пути: не-GET сбрасывает ключи своего семейства (`/api/crm/`, `/api/commercial-offers/`, `/api/requests`, `/api/supply`, прочее — весь кэш компании).

**Швы тестов** — существующие: backend `tests/auth/*` (две компании через `X-Company-Id`), vitest `sm-techno-web/tests/crm`, `tests/auth`, `tests/settings`, e2e Playwright `chromium-390/1280/1600`. Новых тестовых харнессов не заводить.

## Команды и проверка

Рабочая папка — worktree `D:/codex/sm-techno-app/.claude/worktrees/crm-analysis-improvements-51919b`. Python: `D:/codex/sm-techno-app/.venv/Scripts/python.exe` (в worktree `.venv` нет). `sm-techno-web/node_modules` — junction на основной checkout; Turbopack через него не работает — build/dev только с `--webpack`. Полная таблица — `notes.md` §10.

- **Проверка тикета** (минимум перед возвратом): pytest затронутых backend-файлов `<python> -m pytest <файлы> -q --strict-markers`; vitest затронутых файлов `cd sm-techno-web; npx vitest run --config vitest.auth.config.ts <файлы>` (для настроек — `vitest.settings.config.ts`, если затронуты); `npx tsc --noEmit --incremental false`; `npm run lint:ci`.
- **Полная проверка** (оркестратор после тикета): `<python> -m pytest tests/auth -q --strict-markers`; `cd sm-techno-web; npm run test:auth; npm run test:settings; npx tsc --noEmit --incremental false; npm run lint:ci; node --test tests/*.test.mjs; npx next build --webpack`.
- После любого `next dev|build|e2e`: `git checkout -- sm-techno-web/AGENTS.md sm-techno-web/next-env.d.ts`.
- E2E в worktree не поднимаются без временной копии конфига; исполнители e2e не запускают — визуальную проверку делает оркестратор на стенде.
- Параллельные исполнители работают в одном дереве: трогать только свою зону; чужие изменения не откатывать; не коммитить — коммитит оркестратор.

## Выставлено готовыми тасками

- **T01:** `components/crm/reminder-presets.ts` — `REMINDER_PRESETS`, `reminderPresetDueAt` (B1; шторки КП переводит T02). `components/crm/use-call-return.ts` — `markCallStarted`, `useCallReturn`, `CallCompanyProvider` (B2). Черновик итога B3, снимок соседей B4. `save_call` по B5. Аддитивно: `authorName` в событиях CRM, `lastContactAt`/`lastContactOutcome` в списке клиентов (исход только SIRNICE). `components/crm/mobile/mobile-call-context.tsx` — строки «Последний звонок / Перезвонить».
- **T03:** `mail_bridge.MailBridge.lease_expiry`, `LEASE_SECONDS=1800`, `extend_lease(key)`; `mail_api.UNREAD_CACHE_SECONDS=30` (кэш по `(account.id, revision)`). Фронт: `MailInboxHost()` в `app/(crm-workspace)/layout.tsx`, `MailScreen({mode, visible?})`. Контракты API не менялись.
- **T04:** `invalidateApiCache(reason='session', path?)`, экспорт `canCacheGet(path)`; семейства `/api/crm`+`/api/clients`, `/api/commercial-offers`, `/api/requests`, `/api/supply`, прочее — весь кэш; сброс в `fetchWithRetry` для любого успешного не-GET. `rememberTabCompany` пишет `localStorage['sm-techno-last-company:{userId}']`, `clearRememberedCompanies()`. `markReminderSeen(companyId, userId, revision)` (`components/navigation/seen-reminders.ts`). `AppNavItem.requiresOnec`. `useCrmSectionCounts(companyId, userId, role)` без `pathname`. `MobileMoreMenu` получает `company`, `companies`, `onSelectCompany`.
- **T02:** `OfferActions.states(conn, ids, *, with_last=True)`, `offer_crm_client_ids(db, rows)`, `LOSS_REASONS`, `close_won_present(conn)`, `migrate_close_won(conn)`; миграция `2026-12-11-offer-close-won-v1`. Очередь: `by_responsible` (admin/наблюдатель). Воронка: метрика `accepted`, `reason=won` → 422. Блок КП заявки: `stage`, `closure_reason`; `offer_summary.latest_offer.stage`. Фронт: `closeReasonsFor(stage)`, `AcceptOfferSheet`, `NextStep`, `managerPrimaryAction` kind `markSent`, `OFFERS_TABLE_COLUMNS` (`app/commercial-offers/columns.ts`), ключ ширин `-v4`. `stuck_count` = только просроченные перезвоны.
