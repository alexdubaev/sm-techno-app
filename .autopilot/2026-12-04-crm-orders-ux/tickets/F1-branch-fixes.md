# F1 — Исправления по ревью ветки

**Требования:** R03, R11, R13
**Зависит от:** —
**Зона:** `sm-techno-web/components/crm/mobile/` · `sm-techno-web/components/supply/supply-api.ts` · `sm-techno-web/components/supply/request-chat.tsx` · `sm-techno-web/components/requests/request-board.tsx` · `sm-techno-web/tests/e2e/desktop-requests.spec.ts` · `sm-techno-web/tests/e2e/client-request-link.spec.ts` · `sm-techno-web/tests/crm/`
**Волна:** 5
**Ревью:** да — ремонт ветки
**Модель:** сильная

## Что должно заработать

Статус снабжения подписан одинаково на всех экранах, потому что подписи берутся из одного словаря. Тест меню чужой заявки действительно проверяет его отсутствие. У СМ ТЕХНО на телефоне после создания заявки из карточки клиента менеджер возвращается в карточку на вкладку, где виден блок «Заявки».

## Из брифа, дословно

> «Должна сохранится связь создания заявки из карточки клиента»
> «чтоб все было интуитивно понятно»

## Разделы спецификации

Словарь; Истории 35–37; `interfaces.md` F1, T03, T04.

## Критерии приёмки

- [ ] F1 (Spec, один словарь статусов) · mobile-crm-home.tsx:59, supply-api.ts:64, request-chat.tsx:766 · подписи статуса снабжения берутся только из managerStatus/supplyStatus, `supplyLabels` удалён, поиск по «Ждёт принятия» и «Ответ отправлен» в components/ пуст
- [ ] F2 (Craft, тест) · desktop-requests.spec.ts:132 · безусловное `await expect(foreignMenu).toHaveCount(0)` для чужой заявки
- [ ] R1 · request-board.tsx:164 · СМ ТЕХНО, телефон: возврат после создания из карточки клиента открывает вкладку карточки с блоком «Заявки» («Обзор»), а не «Документы»; e2e `client-request-link` проверяет это без ручного клика по «Обзор»
