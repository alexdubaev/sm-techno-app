# F1 — Ремонт ветки по итогам ревью и визуальной проверки

**Требования:** R02, R27, R51, R66, R65, R70, R72, R75, R10, R33
**Зависит от:** —
**Зона:** `sm-techno-web/lib/api.ts` · `sm-techno-web/app/api/[...path]/route.ts` · `sm-techno-web/components/requests/request-api.ts` · `sm-techno-web/components/crm/crm-allocation-actions.tsx` · `sm-techno-web/components/crm/action-queue/offer-action-sheets.tsx` · `pilot/mail/production/webmail.conf` · `stock_sync_web/request_offers.py` · `sm-techno-web/components/crm/mobile/mobile-sheets.tsx` · `sm-techno-web/components/crm/mobile/mobile-client-detail.tsx` · `sm-techno-web/app/commercial-offers/` · `sm-techno-web/components/app-shell.tsx` · `sm-techno-web/components/supply/` · `sm-techno-web/components/admin-dashboard/` · `sm-techno-web/app/settings/mail/` · тесты этих модулей
**Волна:** 3
**Ревью:** да — ремонт ветки
**Модель:** обычная (Sonnet по просьбе владельца)

## Что должно заработать

Устранены находки код-ревью ветки и визуальной проверки на стенде (отчёты: `visual-check.md` этой папки). Поведение, принятое в тасках 01–04, не меняется сверх перечисленного.

## Из брифа, дословно

> «Посмотри, чтобы работало хорошо. Посмотри, чтобы всё было в интерфейсе хорошо, нигде друг на дружку ничего не находило.»

## Разделы спецификации

`spec.md`: «W6» (истории 45, 46), «W7», «W2» (история 16), «W5» (история 36), «W1» (история 1), «W3» (история 22). `interfaces.md`: B10, B11, «Выставлено готовыми тасками» (T02, T04).

## Критерии приёмки

- [ ] Ревью F1 · `lib/api.ts` CACHE_FAMILIES: запись в `/api/commercial-offers/*` сбрасывает также семейство `/api/crm` (и `/api/requests`, если запись создаёт/меняет КП заявки); тест: после POST `/api/commercial-offers/9/callback` повторный GET `/api/crm/reminders/due` идёт в сеть
- [ ] Ревью F2 · `app/api/[...path]/route.ts:150-151`: тайм-аут действует только до получения заголовков ответа (таймер снимается после `fetch`), тело файловых GET (`/api/crm/export`, скачивания КП и документов, `/api/price/*`) не обрывается; тест `node --test`
- [ ] Ревью F3 · у input/select/textarea в шторках КП (`offer-action-sheets.tsx`, общий `requestUi.field` в `components/requests/request-api.ts:21`) и в выборе «Передать» (`crm-allocation-actions.tsx:22`) размер шрифта ≥16 px на узких экранах (например `text-base md:text-sm`); тест на класс/размер
- [ ] Ревью F4 · `webmail.conf`: кэширующий заголовок `static.php` ставится только для ответа 200 (`Header set` без `always` либо `expr=%{REQUEST_STATUS} == 200`); `tests/test_mail_roundcube_config.py` проверяет это
- [ ] Ревью R1 (безопасность) · `request_offers.py:237-264`: `closure_reason` отдаётся только по КП с `can_open=true`, иначе `null`; `stage` отдаётся всем; pytest
- [ ] Визуал D2 · шторки на 390: над липкой шапкой не виден прокручиваемый текст (шапка прилегает к верху шторки, `mobile-sheets.tsx:63,68`), обе темы
- [ ] Визуал D3 · журнал КП на 1280 при раскрытой боковой панели: «Создано» и «Действия» видны без горизонтальной прокрутки таблицы (сумма колонок по фактической ширине контента ~966 px, `app/commercial-offers/columns.ts`, ключ ширин поднять до `-v5`)
- [ ] Визуал D1 · мобильная карточка: шапка вместе с полосой вкладок ≤ ~35% от 844 px — вкладки в одну строку с горизонтальной прокруткой (`mobile-client-detail.tsx:473`)
- [ ] Визуал D4 · `document.title` без повтора названия: «СМ ТЕХНО — <название приложения>» без «СМ ТЕХНО — СМ ТЕХНО» (`app-shell.tsx:388,394`), у SIRNICE аналогично
- [ ] Визуал R75 · тап-цели ≥40 px на 390: кнопки и ссылки нового КП (xs-кнопки, очистка, поле), номера КП в журнале, «К заявкам» в `/supply`, summary в `/dashboard` и `/settings/mail`, ссылка «Команды iPhone» (найти по тексту)
