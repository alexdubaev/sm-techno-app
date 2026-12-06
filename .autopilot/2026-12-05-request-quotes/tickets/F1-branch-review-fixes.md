# F1 — Исправления по ревью ветки

**Требования:** R09, R02, R21
**Зависит от:** —
**Зона:** `sm-techno-web/components/supply/request-chat.tsx` · `sm-techno-web/components/supply/supply-line-quotes.tsx` · `sm-techno-web/components/supply/mobile-request-chat.tsx` · `sm-techno-web/components/requests/request-detail.tsx` · `stock_sync_web/request_lines.py` · `stock_sync_web/request_offers.py` · `tests/auth/test_request_lines.py` · `tests/auth/test_request_offers.py` · `sm-techno-web/tests/crm/supply-line-quotes.test.tsx` · `sm-techno-web/tests/crm/request-detail.test.tsx`
**Волна:** 4
**Ревью:** да — ремонт ветки
**Модель:** сильная

## Что должно заработать

Снабженец не попадает в тупик с «Ценой по заявке», когда у заявки есть позиции, но ни одна не отмечена. История заявки называет каждое событие один раз.

## Из брифа, дословно

> «Поддержи ответ снабжения просто ценой / текстом без файла»
> «Сохрани историю действий»

## Разделы спецификации

Истории 5, 5a, 26; `interfaces.md` B3, F2.

## Критерии приёмки

- [ ] F1 · `sm-techno-web/components/supply/request-chat.tsx:142` — снабженец получает только строки с `needs_supply`; если у заявки есть позиции, но ни одна не отмечена, форма показывает «Цену по заявке», а сервер отвечает 422 «Укажите цену по позициям» — тупик. Условие: поле «Цена по заявке» показывается только при `line_count == 0` у заявки (поле есть в RequestRecord снабженца), иначе блок цен скрыт. (То же в мобильной форме ответа.)
- [ ] F2 · `request_lines.py:284,429`; `request_offers.py:104,132`; `request-detail.tsx:40-41,366-369` — подпись и тело события дублируются («Добавлены позиции · Добавлены позиции: 2», «Создано КП · Создано КП КП-20261205-…»). Условие: каждая запись истории называет событие один раз, например «Добавлены позиции · 2», «Создано КП · КП-20261205-…», «КП отмечено отправленным · КП-…».
