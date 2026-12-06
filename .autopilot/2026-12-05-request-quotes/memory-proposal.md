
## Предложение для CONTEXT.md

Новые строки (формат CONTEXT.md):

- **Позиция заявки** — строка заявки: товар, количество, склад, продажная цена из прайса с источником и отметка «Нужна цена/условия». Название, склад и цену ставит сервер, а не браузер. Не строка заказа 1С и не резерв остатка.
- **Выбранные позиции** — панель менеджера, куда «В заявку» складывает товары с «Остатков», «Работы с прайсом» и «Расценки остатков». Хранится в браузере отдельно по компании и пользователю. Дальше менеджер выбирает клиента и новую или открытую заявку.
- **Нужна цена/условия** — отметка позиции: цены прайса нет или менеджер просит снабжение подтвердить условия. В снабжение уходят только отмеченные позиции.
- **Закупка (снабжение)** — закупочная цена с НДС, которую снабжение указывает по строке. В редакторе КП это справка, в клиентскую цену она не подставляется.
- **Клиентская цена** — продажная цена с НДС в строке КП. Берётся из прайса или вводится менеджером, перед сохранением КП менеджер подтверждает, что проверил её.
- **Цена по заявке** — единственная закупочная цена в ответе снабжения по заявке без позиций. Сервер сохраняет её как одну ручную позицию с названием заявки и количеством 1.
- **КП из заявки** — обычное КП общего журнала, созданное кнопкой «Создать КП» в заявке. Привязано к заявке, нумерация КП не меняется, клиенту не отправляется. У заявки может быть несколько таких КП (пересчёты).
- **Номер заявки в журнале КП** — CMT-0012 или SRN-0003 в колонке «Заявка»: номер заявки со ссылкой, а не номер самого КП. У старых КП там «—».

Неточно теперь:

- **Расценка остатков** — сейчас «…не создаёт КП и не сохраняет подборку». Предлагается: «…сама не создаёт КП. Найденные варианты можно добавить в заявку кнопкой «В заявку», КП создаётся из заявки». Слово «подборка» убрать: оно занято фильтрами заявок.
- **Ответ снабжения** — сейчас «со словами, файлами и временем». Предлагается добавить «и необязательными закупочными ценами по строкам».
- **Передача в снабжение** — сейчас «с комментарием, файлами и сроком». Предлагается добавить «Из позиций уходят только отмеченные «Нужна цена/условия»».

## Предложение для AGENTS.md

Подразделы «Правка без автопилота» и «История git» в AGENTS.md уже есть — не предлагаются. Все строки вставляются в раздел «Заявки, снабжение и CRM — для работы» (между маркерами autopilot), в указанный подраздел.

### Заменить (в тексте AGENTS.md теперь неверно)

- W1. Подраздел «Указатели», вторая строка. Было `docs/adr/0008-request-supply.md` … `0014-notice-kinds-migration.md`. Стало: `- Решения и термины по заявкам: docs/adr/0008-request-supply.md … 0019-single-offer-editor-request-mode.md (позиции и КП из заявки — 0015–0019), словарь — CONTEXT.md («Заявка», «Передача в снабжение», «Свободная заявка», «Запросить повторно», «Подборка», «Позиция заявки», «Выбранные позиции», «КП из заявки»).`
- W2. Подраздел «Команды», строка Backend. После «Остальные файлы заявок:» добавить `test_request_lines.py`, `test_request_offers.py`; рядом указать `tests/test_commercial_offers.py` и `tests/auth/test_company_catalog_offer.py` (КП).
- W3. Подраздел «Команды», строка Frontend vitest. Маска `tests/crm/request-*.test.*` не покрывает `offer-editor-request.test.tsx` и `offer-journal-request.test.tsx`. Дописать: `(КП из заявки: tests/crm/offer-editor-request.test.tsx, offer-journal-request.test.tsx — не подпадают под маску request-*)`.
- W4. Подраздел «Команды», строка E2E. В «Другие спеки заявок» добавить `request-picks.spec.ts`, `request-offer.spec.ts`.

### Добавить

Подраздел «Указатели»:
- A1. `- Позиции заявки: stock_sync_web/request_lines.py (RequestLines, цена и склад ставит сервер), КП из заявки: stock_sync_web/request_offers.py (RequestOfferLink), from-draft: create_commercial_offer_from_draft в stock_sync_web/service.py и маршрут в stock_sync_api.py. Ответ снабжения с line_quotes: request_supply.py.`
- A2. `- Frontend позиций: sm-techno-web/lib/request-picks.ts («Выбранные позиции»), components/requests/request-picks-sheet.tsx, request-lines.tsx, request-offers.tsx, request-lines-api.ts (типы и API позиций/КП). Редактор КП из заявки: app/commercial-offers/new/page.tsx (режим ?request=ID), app/commercial-offers/new/offer-request.ts, catalog-offer-lines.tsx.`
- A3. `- Точки входа «В заявку»: components/stock-page.tsx, app/work-with-price/page.tsx, components/stock/stock-valuation-panel.tsx (проп onPick). Наблюдателю и снабженцу кнопки не показываются.`

Подраздел «Команды»:
- A4. `- Backend, позиции и КП: D:/codex/sm-techno-app/.venv/Scripts/python.exe -m pytest tests/auth/test_request_lines.py tests/auth/test_request_offers.py tests/test_commercial_offers.py -q --strict-markers` (на сборке: 42 passed; весь `tests/auth` — 234 passed).`
- A5. `- Frontend, позиции и КП: cd sm-techno-web; npx vitest run --config vitest.auth.config.ts tests/crm/request-picks.test.tsx tests/crm/request-lines.test.tsx tests/crm/request-offers.test.tsx tests/crm/offer-editor-request.test.tsx tests/crm/offer-journal-request.test.tsx` (весь `tests/crm tests/settings` — 317 passed).`
- A6. `- E2E позиций и КП (обе компании): тот же запуск, что выше, со спеками tests/e2e/request-picks.spec.ts (прайс → заявка → КП без снабжения) и tests/e2e/request-offer.spec.ts (ответ снабжения → КП из заявки → журнал ↔ заявка). Сид — tests/support/run_auth_backend.py.`

Подраздел «Подводные камни»:
- A7. `- Цена позиции только с сервера: RequestLines.add берёт имя, склад, остаток и цену по item_id/warehouse_id из БД компании, цену из браузера игнорирует (ADR 0015). Добавление позиций и КП не пишут в stock_balances, item_warehouse_balances, order_reservations.`
- A8. `- Закупочная цена снабжения (supply_purchase_price_vat) никогда не копируется в sale_price_vat и в клиентскую цену КП. В редакторе это справка «Закупка (снабжение)» (ADR 0016). Снабженец видит только свои строки без продажных цен (price_source=null).`
- A9. `- Схема позиций и КП — одна аддитивная миграция 2026-12-05-request-offers-v1 (request_lines, request_line_batches, request_offers, commercial_offer_operations); проверка «уже применено» — migration_present в request_lines.py, ветка в _migration_target_is_present. Существующие таблицы не пересобирать. Перед выпуском — проверка на копии рабочей БД и backup, как у ADR 0014.`
- A10. `- КП из заявки: POST /api/commercial-offers/from-draft с requestId обязательно требует operationKey (формат [A-Za-z0-9_-]{8,128}). Повтор с тем же ключом и телом возвращает то же КП, с другим телом — 409 (таблица commercial_offer_operations, ADR 0018). Ключ в форме держится в useRef, кнопка блокируется на время запроса.`
- A11. `- from-draft с requestId: клиент КП обязан совпадать с клиентом заявки (clientSource='local'), заявка не в архиве, у каждой строки есть priceVat. КП создаётся и привязывается (request_offers, событие offer_created) одной транзакцией. Клиенту КП не отправляется, mark-sent пишет только событие offer_sent.`
- A12. `- Ответ снабжения: поле line_quotes (JSON в multipart POST /api/supply/{id}/answer), запись через RequestLines.apply_supply_quotes_in_tx в той же транзакции, что и сообщение. Только строки с needs_supply=1. line_id=null допустим лишь у заявки без позиций (создаётся ручная позиция).`
- A13. `- offer_count и latest_offer в RequestRecord заполняет RequestBoard.request_extras (вместе с line_count и lines_need_supply); править там же, не в роутерах. Новые события lines_added, line_changed, line_removed, offer_created, offer_sent — события заявки (request_events), не Telegram: CHECK request_notification_events не менялся.`
- A14. `- «Выбранные позиции» живут в localStorage по ключу sm-techno-request-picks:{companyId}:{userId} (lib/request-picks.ts), синхронизация вкладок через событие sm-techno-request-picks-change. Слово «Подборка» занято фильтрами /requests, для корзины использовать «Выбранные позиции».`
- A15. `- Ссылки на /commercial-offers/[id] и из журнала КП в заявку строить через withCompanyNavigation / withCompanyContext (lib/company-context.ts), иначе SIRNICE откроется как СМ ТЕХНО. Журнал КП: колонка «Заявка» из requestNumber/requestId.`
- A16. `- managerPrimaryAction (components/requests/request-detail.tsx) получил вид offer («Создать КП»): после ответа снабжения при клиенте и offer_count == 0, либо до передачи при line_count > 0 и lines_need_supply == 0. Подписи не копировать в экраны (ADR 0009).`

Итого: 4 замены (W1–W4) и 16 добавлений (A1–A16) — 20 строк.
