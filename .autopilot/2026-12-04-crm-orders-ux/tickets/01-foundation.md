# 01 — Фундамент: статусы, непрочитанные, действия снабжения, примитивы стекла

**Требования:** R01, R02, R09, R10, R17i, A02
**Зависит от:** —
**Зона:** `stock_sync_web/request_board.py` · `stock_sync_web/request_supply.py` · `stock_sync_web/request_notifications.py` · `stock_sync_web/database.py` (только если нужна миграция) · `tests/auth/test_request_*.py` · `sm-techno-web/components/requests/request-status.ts` · `sm-techno-web/components/requests/request-status-chip.tsx` · `sm-techno-web/components/requests/use-request-filters.ts` · `sm-techno-web/components/requests/use-request-data.ts` · `sm-techno-web/components/crm/crm-sheet.tsx` · `sm-techno-web/components/crm/crm-fab.tsx` · `sm-techno-web/app/crm-surfaces.css` · `sm-techno-web/components/supply/supply-api.ts` (типы) · `sm-techno-web/tests/crm/request-status.test.ts` · `sm-techno-web/tests/crm/request-filters.test.ts`
**Волна:** 1
**Ревью:** да — фундамент
**Модель:** сильная

## Что должно заработать

Сервер отдаёт всё, что нужно новым экранам: кто исполнитель, прочитан ли ответ, когда была последняя активность. Непрочитанные больше не засоряются чужими передачами. Снабжение может снять заявку с себя, а менеджер может запросить ответ повторно, поменять срок и вернуть заявку из архива. Срок в прошлом отклоняется. Telegram сообщает менеджеру о взятии в работу, а исполнителю о сообщении менеджера. На фронте появляются общие кирпичи: единый словарь статусов и сроков с сортировкой по срочности, шторка и плавающая кнопка в стекле, состояние фильтров в URL, загрузка данных без мигания. Экраны пока не переделываются: добавляются только типы и кирпичи, существующие экраны продолжают работать.

## Из брифа, дословно

> «посмотрел как все устроено и проработал логику и ошибки»
> «главное чтоб наш стеклянный стиль оставался»
> «Q3 можно трогать и изменять все что потребуется»

## Разделы спецификации

Словарь, Истории 3–8, 10, 11, 14, 32, 33, 44, 51; Решения по реализации (Backend, Непрочитанные, Reopen, Release, Frontend). Контракты — `interfaces.md` B1, B2, F1–F4.

## Критерии приёмки

- [ ] `/api/requests`: каждый элемент содержит `supply_status` (null для непереданных), `assignee_name`, `answered_at`, `answer_unread`, `activity_at`, `unread_count`; параметр `client_id` фильтрует по клиенту с прежними правами
- [ ] `/api/supply`: элементы содержат `assignee_user_id`, `contact_phone`, `stage_name`, `activity_at`
- [ ] Сообщение передачи не увеличивает `unread_count` ни у кого; у менеджера-не-участника `unread_count = 0` и `answer_unread = false`; `answer_unread` гаснет после отметки прочтения ответа создателем — pytest
- [ ] `release`, `reopen`, `supply/due`, `restore` работают по правам `interfaces.md` B1 и пишут события `released`, `reopened`, `due_changed`, `restored`; запрещённые случаи дают 403/409; `reopen` идемпотентен по `operation_key` — pytest
- [ ] `handoff` и `supply/due` с прошедшим сроком дают 422 «Срок ответа уже прошёл»
- [ ] Thread содержит `can_release`, `can_reopen`, `can_change_due`
- [ ] Outbox получает `supply_claimed` (создателю) и `manager_message` (исполнителю) — pytest
- [ ] `request-status.ts`: `managerStatus`, `supplyStatus`, `dueView`, `urgencyRank`, `sortByUrgency`, `sortSupplyQueue` покрыты vitest, включая просрочку, «осталось < 24 ч» и скрытие срока после ответа
- [ ] `useRequestFilters` читает и пишет URL, не трогает `request/tab/message/client/new/from`, по умолчанию `mine=true` для менеджера и `false` для admin/observer, запоминает выбор в localStorage — vitest
- [ ] `CrmSheet` (снизу на телефоне, панелью справа на десктопе, Esc и фон закрывают, фокус внутри) и `CrmFab` работают в стекле и классике; токены `--crm-overdue`, `--crm-today`, `--crm-progress` добавлены, существующие не изменены
- [ ] Прежние тесты зелёные: pytest tests/auth, `npm run test:auth`, `test:settings`, lint, tsc
