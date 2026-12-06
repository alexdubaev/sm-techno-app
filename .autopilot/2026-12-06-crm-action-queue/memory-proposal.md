# Предложение в AGENTS.md и docs/architecture.md

`AGENTS.md` и `docs/architecture.md` не изменены. Каждый пункт ниже вставляет владелец. Все пути и команды проверены в worktree.

## Что в AGENTS.md теперь неверно

- Раздел «Заявки, снабжение и CRM → Команды», E2E: «проекты ширин `chromium-390`, `chromium-1280`, `chromium-1600`». Добавился проект `webkit-iphone` (iPhone 13 в WebKit), он ограничен тремя спеками. Пункт П1 заменяет эту фразу.
- Тот же раздел, E2E: «Другие спеки заявок…». Спеки КП и очереди в список не входят. Пункт П2.
- «Подводные камни → Схема»: сказано, что миграции живут в `WEB_MIGRATIONS` и у каждой есть проверка в `_migration_target_is_present`. Это верно, но у `2026-12-06-offer-actions-v1` логика вынесена в `stock_sync_web/offer_actions.py` (`migrate`, `migration_present`). Пункт П8.
- «Подводные камни → Имена URL-параметров»: список `/requests` и `/supply` верный, но появилась страница `/crm/actions` с параметрами `bucket`, `responsible`, `stuck`. Пункт П4.

## Пункты для вставки

**П1. Раздел «Команды» (заменить фразу про проекты ширин в строке E2E заявок), плюс шаг установки браузеров.**
- Проекты Playwright: `chromium-390`, `chromium-1280`, `chromium-1600` и `webkit-iphone` (эмуляция iPhone 13, `testMatch` только `action-queue`, `offer-acceptance`, `offer-funnel`). `npm ci` браузеры не ставит: на чистой машине сначала `cd sm-techno-web; npx playwright install chromium webkit`.

**П2. Раздел «Команды» (новая строка после E2E заявок).**
- Тесты очереди, КП, согласия и воронки. Backend: `D:/codex/sm-techno-app/.venv/Scripts/python.exe -m pytest tests/auth/test_action_queue.py tests/auth/test_offer_actions.py tests/auth/test_offer_acceptance.py tests/auth/test_offer_funnel.py tests/test_commercial_offers.py tests/test_crm_reminders_api.py tests/test_web_migration_registry.py -q --strict-markers`. Frontend: `cd sm-techno-web; npx vitest run --config vitest.auth.config.ts tests/crm/offer-status.test.ts tests/crm/action-queue.test.tsx tests/crm/offer-journal-mobile.test.tsx tests/crm/offer-acceptance.test.tsx tests/crm/offer-funnel.test.tsx`. E2E (PowerShell, из `sm-techno-web`): `$env:SM_TECHNO_TEST_PYTHON='D:\codex\sm-techno-app\.venv\Scripts\python.exe'; npm run test:auth:e2e -- --project=chromium-390 --project=chromium-1600 --project=webkit-iphone tests/e2e/action-queue.spec.ts tests/e2e/offer-acceptance.spec.ts tests/e2e/offer-funnel.spec.ts`. Скриншотные сценарии идут только на `chromium-390` и `chromium-1280`, на остальных проектах они пропускаются.

**П3. Раздел «Указатели».**
- Очередь «Требует действия», перезвон по КП, согласие, проверка перед счётом, воронка КП: `docs/architecture.md`, подраздел «Очередь действий по КП»; решения — `docs/adr/0020-offer-first-send-stored-separately.md` … `0025-offer-does-not-create-invoice.md`.

**П4. «Подводные камни», рядом с пунктом про имена URL-параметров.**
- Параметры `/crm/actions`: `bucket` (одна из `answer_no_offer`, `offer_not_sent`, `contact_due`, `accepted_no_invoice`), `responsible`, `stuck`. Карточка КП читает `?check=1` (открыть «Проверку перед счётом»). Имена не переименовывать: это сохранённые ссылки.

**П5. «Подводные камни».**
- Подписи стадий КП (`Черновик`, `Отправлено` и т.д.), групп очереди, причин закрытия и «следующий шаг» — только `sm-techno-web/components/offers/offer-status.ts` (`offerStageView`, `offerNextStep`, `BUCKET_LABELS`, `CLOSE_REASON_LABELS`). Копий в экранах не заводить. Подписи статуса снабжения по-прежнему только в `request-status.ts`.

**П6. «Подводные камни».**
- Стадия КП считается в одном месте: `offer_stage()` в `stock_sync_web/offer_actions.py` (closed > accepted > sent > draft). Не выводить стадию из `commercial_offers.status` или `sent_at` в новом коде: «отправлено» — это `first_sent_at`, а `sent_at` меняется при каждой повторной отметке. Очередь, воронка и журнал берут состояние через `OfferActions.states` / `annotate`, а не своим SQL.

**П7. «Подводные камни».**
- Перезвон по КП — строка `crm_reminders` с `offer_id`, не отдельная сущность. На КП допустим один активный перезвон (частичный уникальный индекс `crm_reminders_one_active_per_offer`). `due_at` — UTC с `Z`, остальные даты КП — наивная UTC-строка. В UI вводить через `moscowInputToUtc`, показывать через `formatMoscowDateTime` (оба разбирают через `parseServerDate`). Закрытие КП отменяет активный перезвон в той же транзакции.

**П8. «Подводные камни → Схема» (дописать после пункта про `request_notification_events`).**
- Миграция `2026-12-06-offer-actions-v1` (`offer_actions.migrate`, `offer_actions.migration_present`) только добавляет: колонки `first_sent_*` у `commercial_offers`, `offer_id` и `result` у `crm_reminders`, таблицы `commercial_offer_closures`, `commercial_offer_acceptances`, `commercial_offer_acceptance_lines`. Старые КП с `sent_at` получают `first_sent_source='legacy'`: воронка исключает их из `answer_to_send` и показывает в блоке «Покрытие». Перед выпуском — проверка на копии рабочей БД и backup, как для остальных миграций.

**П9. «Подводные камни».**
- Статус оплаты КП всегда `unverified` («не сверено»), пока для компании не зарегистрирован источник: `register_payment_source` в `stock_sync_web/offer_payments.py` вызывается только в тестах, реестр `payment_sources()` в рабочем коде пуст. Согласие клиента и отметка менеджера оплату не меняют. Счёт из КП не создаётся (ADR 0025), в остатки, резервы и 1С новый код не пишет. Метрика воронки `paid_conversion` без источника имеет `state='unverified'`, `value=null`.

**П10. «Подводные камни».**
- «Проверка перед счётом» (`OfferAcceptance.invoice_check`, `offer_acceptance.py`) только читает `item_warehouse_balances`, `order_reservations` и ответ снабжения. Без строки баланса склада берёт цену каталога и подписывает источник «остатков по складам нет». Проверка приходит только в ответе `GET|POST /api/commercial-offers/{id}/acceptance` при активном согласии, отдельного маршрута нет.

**П11. «Подводные камни».**
- Очередь `GET /api/crm/action-queue` (`stock_sync_web/action_queue.py`): горизонт 30 дней (`QUEUE_HORIZON_DAYS`, ADR 0024), 200 карточек на группу, `counts` считаются без предела и без `bucket`. Фронт берёт счётчики из ответа без `bucket`. Видимость КП берётся из `list_commercial_offers_for_user`, заявок — из `RequestBoard`; не дублировать свои фильтры доступа.
- Новые GET-маршруты, которые видит наблюдатель, добавлять в `OBSERVER_READ_ROUTES` (`stock_sync_web/observer_access.py`): сейчас там `/api/crm/action-queue`, `/api/crm/offer-funnel`, `/api/commercial-offers/{offer_id}/acceptance`. Воронка (`offer_funnel.py`, `GET /api/crm/offer-funnel`, окно ≤ 92 дней) доступна только admin и наблюдателю, остальным 403.

**П12. «Команды → Ручной стенд» (дописать к строке про стенд).**
- Тестовый лаунчер `tests/support/run_auth_backend.py` содержит `POST /api/e2e/offer-stock` (только admin, только в этом лаунчере): двигает цену, остаток и склад синтетического товара для сценариев проверки перед счётом. Свободные порты для второго стенда: `SM_TECHNO_E2E_BACKEND_PORT=18110` и `--port 13110`, чтобы не занимать 18000/13000 e2e-раннера.

## Абзац для docs/architecture.md

Вставить в раздел «Заявки, снабжение и CRM» после блока «Позиции заявки и КП из заявки».

### Очередь действий по КП

Очередь «Требует действия» (`/crm/actions`, блок на `/crm`) показывает четыре группы: `answer_no_offer`, `offer_not_sent`, `contact_due`, `accepted_no_invoice`. Это не прежняя лента «Требуют внимания» заявок. Модули backend:
- `offer_actions.py` — стадия КП (`offer_stage`), первая отправка (`first_sent_*`, пишется один раз), перезвон как `crm_reminders` с `offer_id`, закрытие с причиной, миграция `2026-12-06-offer-actions-v1`.
- `action_queue.py` — сборка очереди из КП (`list_commercial_offers_for_user`) и заявок (`RequestBoard`), горизонт 30 дней.
- `offer_acceptance.py` — согласие клиента по строкам и количествам (отдельная запись, ADR 0022), «проверка перед счётом» только по чтению остатков и цен.
- `offer_payments.py` — реестр источников оплаты; в рабочем коде пуст, статус оплаты «не сверено» (ADR 0023).
- `offer_funnel.py` — метрики воронки КП для `/dashboard` (`components/admin-dashboard/offer-funnel.tsx`), у каждой метрики подписаны период, знаменатель и источник.

Frontend: `components/crm/action-queue/*` (панель, страница, карточка, шторки действий), `components/offers/*` (подписи стадий `offer-status.ts`, согласие, цепочка, проверка перед счётом, карточки журнала на телефоне). Сохранение КП, отметка отправки и согласие не отправляют ничего клиенту, не создают счёт и не меняют остатки, резервы и 1С (ADR 0020, 0025).
