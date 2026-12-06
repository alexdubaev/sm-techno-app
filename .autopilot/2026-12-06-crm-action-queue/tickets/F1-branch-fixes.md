# F1 — Ремонт ветки по итогам код-ревью

**Требования:** R04, R08, R06, R14, G01, R27, R38
**Зависит от:** —
**Зона:** `stock_sync_web/offer_actions.py` · `stock_sync_web/action_queue.py` · `stock_sync_web/database.py` · `stock_sync_api.py` · `tests/auth/test_offer_actions.py` · `tests/auth/test_action_queue.py` · `sm-techno-web/components/offers/` · `sm-techno-web/components/crm/action-queue/` · `sm-techno-web/app/commercial-offers/` · `sm-techno-web/components/admin-dashboard/offer-funnel.tsx` · `sm-techno-web/app/globals.css` · `sm-techno-web/lib/api.ts` · `sm-techno-web/lib/types.ts` · `sm-techno-web/playwright.auth.config.ts` · `sm-techno-web/tests/crm/` · `sm-techno-web/tests/e2e/`
**Волна:** 5
**Ревью:** да — ремонт ветки
**Модель:** сильная

## Что должно заработать

Перезвон, назначенный admin другому менеджеру, работает до конца: исполнитель сохраняется при переносе, может перенести и завершить и видит задачу. Первая отправка совпадает по времени с отметкой. Черновик с активным перезвоном не пропадает из очереди. Новые экраны выглядят как остальная CRM в обеих темах. На телефоне у карточки одна широкая кнопка. Согласованный КП можно закрыть. Даты и подписи берутся из общих модулей. Эмуляция iPhone WebKit запускает ровно те спеки, что проверены.

## Из брифа, дословно

> «Сохранять исполнителя, срок и результат, позволять перенос и завершение»
> «Одно основное действие в карточке в зависимости от состояния»
> «Первую отметку отправки хранить стабильной для аналитики»
> «Мобильный журнал КП: карточка без горизонтальной прокрутки, видны клиент, номер, сумма, статус, следующий шаг и ссылка»

## Разделы спецификации

Истории 3a, 7, 9, 11, 20, 21, 28, 35, 46. `interfaces.md` — B1, B3, F0, F1, F2, все «Таск NN (готов)».

## Критерии приёмки (замечания ревью, дословно)

- [ ] Backend F1 (R08): (a) when an active callback exists and `assigneeId` is omitted, the current owner is kept; (b) the active-callback owner can reschedule and complete; (c) the admin's assignee choice is limited to users who can read the KP — a new `GET /api/commercial-offers/{id}/callback-assignees` → `{assignees:[{user_id, name}]}` (in `OBSERVER_READ_ROUTES` not needed: admin only) lists exactly those, and `schedule_callback` rejects anyone else with 422 «Исполнитель не видит это КП»; (d) the assignee must have role admin or manager in this company (company membership/projection, not just `users.role`) — revoked, supplier, observer rejected
- [ ] Backend F2: `record_first_send_in_tx` receives `now` from `mark_commercial_offer_sent`, so on the first mark `first_sent_at == sent_at`
- [ ] Backend R1 (G01): a draft KP older than 30 days with an active callback stays in the queue (`offer_not_sent`), as do any KP with an active callback
- [ ] Frontend 1: on `/commercial-offers`, `/commercial-offers/[id]` and the `/dashboard` funnel the badges have their tone background, panels have a border, and controls look like buttons, in both themes (the `crm-*` classes only work inside `.crm-request-ui` — wrap the new blocks or scope the styles; do not restyle unrelated screens)
- [ ] Frontend 2: at 390 only the primary action is full width; «Скачать Excel» and «Закрыть КП» are compact (auto width, icon or «…» menu) and keep a 44 px touch target
- [ ] Frontend 3: `webkit-iphone` is limited with `testMatch` to action-queue, offer-acceptance and offer-funnel specs, and all three pass on it
- [ ] Frontend 4: «Закрыть КП» is available for an agreed offer on the offer card and on `accepted_no_invoice` cards
- [ ] Frontend 5: `callbackDue` on the offer card is parsed through `parseServerDate`
- [ ] Frontend 6: the strings «Дата не назначена», «Перезвон дд.мм», «Просрочено ·» in `action-card.tsx` and «Закрыто» in `app/commercial-offers/page.tsx` `STAGE_FILTERS` come from `offer-status.ts`, and the queue callback label shares its source with `offerNextStep`
- [ ] Admin assignee picker in `CallbackSheet` (queue and offer card) uses `GET …/callback-assignees`
- [ ] All checks green: `tests/auth`, vitest `tests/crm tests/settings`, `lint:ci`, `tsc`, `build`, `node --test tests/*.test.mjs`, e2e action-queue/offer-acceptance/offer-funnel on chromium-390, chromium-1280, webkit-iphone
