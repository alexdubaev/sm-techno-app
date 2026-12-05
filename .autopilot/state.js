window.STATE =
{
  "version": 2,
  "slug": "request-quotes",
  "dir": "2026-12-05-request-quotes--wip",
  "title": "КП из заявок и прайса: связка заявок, снабжения, остатков и журнала КП",
  "mode": "full",
  "depth": "deep",
  "tier": "T2",
  "briefFile": "2026-12-05-brief.md",
  "memoryFile": "AGENTS.md",
  "memoryOwner": "autopilot",
  "skillDir": "C:/Users/Alexandr/.claude/skills/autopilot",
  "baseCommit": null,
  "startedAt": "2026-12-05T21:48:05+03:00",
  "updatedAt": "2026-12-05T22:06:35+03:00",
  "finishedAt": null,
  "stages": [
    {
      "id": "preflight",
      "status": "done",
      "startedAt": "2026-12-05T21:48:05+03:00",
      "finishedAt": "2026-12-05T21:48:22+03:00"
    },
    {
      "id": "manifest",
      "status": "done",
      "startedAt": "2026-12-05T21:48:22+03:00",
      "finishedAt": "2026-12-05T21:48:33+03:00"
    },
    {
      "id": "briefing",
      "status": "skipped",
      "startedAt": "2026-12-05T21:48:33+03:00",
      "finishedAt": "2026-12-05T21:48:43+03:00",
      "note": "полный автомат — самобрифинг; развилки решаются в спецификации после разведки кода"
    },
    {
      "id": "spec",
      "status": "done",
      "startedAt": "2026-12-05T21:48:44+03:00",
      "finishedAt": "2026-12-05T22:04:17+03:00"
    },
    {
      "id": "plan",
      "status": "active",
      "startedAt": "2026-12-05T22:04:17+03:00"
    },
    {
      "id": "build",
      "status": "pending"
    },
    {
      "id": "review",
      "status": "pending"
    },
    {
      "id": "final",
      "status": "pending"
    }
  ],
  "requirements": {
    "total": 30,
    "done": 0,
    "inTicket": 30,
    "inSpec": 0,
    "placeholder": 0,
    "deferred": 0,
    "dropped": 0
  },
  "tickets": [
    {
      "id": "01",
      "title": "Позиции заявки и ответ снабжения ценой (backend)",
      "requirements": [
        "R04",
        "R09",
        "R10",
        "R11",
        "R13",
        "R14",
        "R16",
        "R17",
        "R18",
        "R24",
        "R25",
        "R28",
        "R29",
        "R30i"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "stock_sync_web/request_lines.py",
        "stock_sync_web/request_board.py",
        "stock_sync_web/request_supply.py",
        "stock_sync_web/database.py",
        "stock_sync_web/observer_access.py",
        "stock_sync_api.py",
        "tests/auth/test_request_lines.py"
      ],
      "review": "да — фундамент (миграция схемы с пользовательскими данными)",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "02",
      "title": "КП из заявки: связь, идемпотентность, история (backend)",
      "requirements": [
        "R01",
        "R02",
        "R03",
        "R05",
        "R07",
        "R15",
        "R19",
        "R20",
        "R21",
        "R22",
        "R23",
        "R24",
        "R25"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "stock_sync_web/service.py",
        "stock_sync_web/database.py",
        "stock_sync_web/request_deals.py",
        "stock_sync_web/request_offers.py",
        "/api/commercial-offers*",
        "/api/requests/{id}/offers",
        "stock_sync_api.py",
        "tests/auth/test_request_offers.py",
        "tests/test_commercial_offers.py"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "03",
      "title": "«В заявку» из прайса и позиции/КП в карточке заявки (frontend)",
      "requirements": [
        "R01",
        "R04",
        "R05",
        "R06",
        "R09",
        "R10",
        "R13",
        "R14",
        "R15",
        "R16",
        "R17",
        "R18",
        "R20",
        "R24",
        "R25",
        "R30i"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "sm-techno-web/lib/request-picks.ts",
        "sm-techno-web/components/requests/**",
        "sm-techno-web/components/supply/**",
        "sm-techno-web/components/stock-page.tsx",
        "sm-techno-web/components/stock/stock-valuation-panel.tsx",
        "sm-techno-web/app/work-with-price/page.tsx",
        "sm-techno-web/tests/crm/request-picks*",
        "request-lines*",
        "request-offers*",
        "supply-line-quotes*"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "04",
      "title": "Редактор КП из заявки и журнал со ссылкой на заявку (frontend)",
      "requirements": [
        "R03",
        "R07",
        "R08",
        "R10",
        "R11",
        "R12",
        "R19",
        "R20",
        "R21",
        "R22",
        "R23",
        "R25"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "sm-techno-web/app/commercial-offers/**",
        "sm-techno-web/lib/api.ts",
        "sm-techno-web/lib/types.ts",
        "sm-techno-web/tests/crm/offer-editor*",
        "offer-journal*"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "05",
      "title": "Синтетический стенд и сквозная приёмка обеих компаний",
      "requirements": [
        "R23",
        "R24",
        "R25",
        "R26",
        "R27",
        "R28"
      ],
      "blockedBy": [
        "02",
        "03",
        "04"
      ],
      "wave": 3,
      "zone": [
        "tests/support/run_auth_backend.py",
        "sm-techno-web/tests/e2e/request-picks.spec.ts",
        "sm-techno-web/tests/e2e/request-offer.spec.ts"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    }
  ],
  "tests": null,
  "debt": {
    "placeholders": [],
    "assumptions": [
      "«Подтверждённая продажная цена» = положительная цена прайса (склад у СМ ТЕХНО, items.price у SIRNICE) на момент добавления",
      "«Номер CMT/SRN» в журнале КП = номер связанной заявки; нумерация самих КП прежняя",
      "КП показывается блоком и в истории заявки, шкала «Создана → Снабжение → Ответ → Сделка» не меняется",
      "КП из заявки — только через редактор (не Excel) и только для привязанного клиента"
    ],
    "emptyEnv": []
  },
  "additions": [],
  "coverage": {
    "found": 4,
    "fixed": 3,
    "deferred": 1,
    "items": [
      "H3 — «номер CMT/SRN» в журнале КП принят как номер заявки (ASSUMPTION); нумерация КП прежняя"
    ]
  },
  "concerns": [],
  "blind": null,
  "beats": [
    "2026-12-05T21:48:05+03:00",
    "2026-12-05T21:48:21+03:00",
    "2026-12-05T21:48:22+03:00",
    "2026-12-05T21:48:33+03:00",
    "2026-12-05T21:48:43+03:00",
    "2026-12-05T21:48:44+03:00",
    "2026-12-05T21:50:48+03:00",
    "2026-12-05T21:51:18+03:00",
    "2026-12-05T22:03:14+03:00",
    "2026-12-05T22:04:16+03:00",
    "2026-12-05T22:04:17+03:00",
    "2026-12-05T22:06:33+03:00",
    "2026-12-05T22:06:34+03:00",
    "2026-12-05T22:06:35+03:00"
  ],
  "rev": 15,
  "waiting": null,
  "waits": [
    {
      "kind": "stop",
      "from": "2026-12-05T21:50:48+03:00",
      "to": "2026-12-05T21:51:18+03:00"
    }
  ],
  "log": [
    {
      "t": "2026-12-05T21:48:05+03:00",
      "k": "init"
    },
    {
      "t": "2026-12-05T21:48:22+03:00",
      "k": "stage",
      "id": "manifest",
      "act": "start"
    },
    {
      "t": "2026-12-05T21:48:33+03:00",
      "k": "stage",
      "id": "briefing",
      "act": "start"
    },
    {
      "t": "2026-12-05T21:48:43+03:00",
      "k": "stage",
      "id": "briefing",
      "act": "skip",
      "note": "полный автомат — самобрифинг; развилки решаются в спецификации после разведки кода"
    },
    {
      "t": "2026-12-05T21:48:44+03:00",
      "k": "gate",
      "g": "G1",
      "ok": false,
      "open": 30,
      "total": 30
    },
    {
      "t": "2026-12-05T21:48:44+03:00",
      "k": "stage",
      "id": "spec",
      "act": "start"
    },
    {
      "t": "2026-12-05T21:50:48+03:00",
      "k": "ask",
      "kind": "stop",
      "note": "пользователь остановил сборку; ждём указаний"
    },
    {
      "t": "2026-12-05T21:51:18+03:00",
      "k": "answered",
      "kind": "stop"
    },
    {
      "t": "2026-12-05T22:03:14+03:00",
      "k": "add",
      "key": "debt.assumptions",
      "n": 4
    },
    {
      "t": "2026-12-05T22:04:16+03:00",
      "k": "gate",
      "g": "G2",
      "ok": true,
      "found": 4,
      "fixed": 3,
      "deferred": 1
    },
    {
      "t": "2026-12-05T22:04:17+03:00",
      "k": "stage",
      "id": "plan",
      "act": "start"
    },
    {
      "t": "2026-12-05T22:06:33+03:00",
      "k": "tier",
      "v": "T2"
    },
    {
      "t": "2026-12-05T22:06:34+03:00",
      "k": "tickets",
      "n": 5
    },
    {
      "t": "2026-12-05T22:06:35+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    }
  ],
  "reqList": [
    {
      "id": "R01",
      "text": "«ответило снабжение, менеджер получил заявку и сразу из заявки у него была возможность создать коммерческое предложение»",
      "status": "in-ticket"
    },
    {
      "id": "R02",
      "text": "«И это тоже фиксировалось всё в CRM-системе»",
      "status": "in-ticket"
    },
    {
      "id": "R03",
      "text": "«чтобы это было связано с карточками заявок» (журнал КП ↔ заявки)",
      "status": "in-ticket"
    },
    {
      "id": "R04",
      "text": "«из прайс-листов можно было сразу добавить в заявку к определенному клиенту»",
      "status": "in-ticket"
    },
    {
      "id": "R05",
      "text": "«если это из прайса добавлено, можно было сделать коммерческое предложение, минуя снабжение, потому что цены из прайса есть»",
      "status": "in-ticket"
    },
    {
      "id": "R06",
      "text": "«Менеджер открывает свою заявку после ответа снабжения и нажимает «Создать КП»»",
      "status": "in-ticket"
    },
    {
      "id": "R07",
      "text": "«Клиент и позиции подтягиваются из заявки»",
      "status": "in-ticket"
    },
    {
      "id": "R08",
      "text": "«менеджер проверяет клиентскую цену перед сохранением»",
      "status": "in-ticket"
    },
    {
      "id": "R09",
      "text": "«Поддержи ответ снабжения просто ценой / текстом без файла»",
      "status": "in-ticket"
    },
    {
      "id": "R10",
      "text": "«не путай закупочную и продажную цену»",
      "status": "in-ticket"
    },
    {
      "id": "R11",
      "text": "«не угадывай разбивку свободного текста на несколько строк»",
      "status": "in-ticket"
    },
    {
      "id": "R12",
      "text": "«Если данных не хватает, дай заполнить их вручную в редакторе»",
      "status": "in-ticket"
    },
    {
      "id": "R13",
      "text": "«Из «Работа с прайсом» / «Каталог товаров» и «Остатки» менеджер выбирает позиции, количество, конкретного клиента»",
      "status": "in-ticket"
    },
    {
      "id": "R14",
      "text": "«добавляет в новую либо подходящую существующую заявку»",
      "status": "in-ticket"
    },
    {
      "id": "R15",
      "text": "«При наличии подтверждённых продажных цен можно сразу создать КП без отправки в снабжение»",
      "status": "in-ticket"
    },
    {
      "id": "R16",
      "text": "«Для смешанных заявок продумай явное выделение/передачу только строк, где нужны цена или условия»",
      "status": "in-ticket"
    },
    {
      "id": "R17",
      "text": "«Учитывай правильный склад, источник/значение цены, НДС, отсутствие цены или остатка»",
      "status": "in-ticket"
    },
    {
      "id": "R18",
      "text": "«не обещай наличие автоматически и не списывай остаток»",
      "status": "in-ticket"
    },
    {
      "id": "R19",
      "text": "«Один существующий журнал КП, не дубль»",
      "status": "in-ticket"
    },
    {
      "id": "R20",
      "text": "«При сохранении предложения сохраняй связь с заявкой и клиентом, видимую в обе стороны: в заявке номер и статус КП, в журнале/карточке КП номер CMT/SRN и ссылка на заявку»",
      "status": "in-ticket"
    },
    {
      "id": "R21",
      "text": "«Сохрани историю действий, старые КП, нумерацию и ручное создание»",
      "status": "in-ticket"
    },
    {
      "id": "R22",
      "text": "«сохранение КП не означает отправку клиенту» / «Не вводи автоматическую отправку клиентам»",
      "status": "in-ticket"
    },
    {
      "id": "R23",
      "text": "«Проверь повторную отправку формы без дублей»",
      "status": "in-ticket"
    },
    {
      "id": "R24",
      "text": "«границы компании, филиала/склада если применимо и права менеджера/снабженца/наблюдателя»",
      "status": "in-ticket"
    },
    {
      "id": "R25",
      "text": "«у СМ ТЕХНО текущая форма требует Excel, у SIRNICE есть редактор каталога» — работа в обеих компаниях",
      "status": "in-ticket"
    },
    {
      "id": "R26",
      "text": "«Проведи локальную сквозную приёмку обоих маршрутов для обеих компаний на синтетических данных, десктоп и мобильный»",
      "status": "in-ticket"
    },
    {
      "id": "R27",
      "text": "«и целевое ревью; в конце дай ветку/коммит или PR и короткий отчёт, что реально проверено»",
      "status": "in-ticket"
    },
    {
      "id": "R28",
      "text": "«Не сливай в main, не деплой, не подключай 1С, Telegram и не меняй рабочие базы»",
      "status": "in-ticket"
    },
    {
      "id": "R29",
      "text": "«Делай в отдельной ветке/worktree от актуального main, не перезаписывай чужие изменения»",
      "status": "in-ticket"
    },
    {
      "id": "R30i",
      "text": "(подразумевается) из «Оценки остатков» вместо статического Excel без журнала — путь в заявку/КП",
      "status": "in-ticket"
    }
  ],
  "gates": {
    "G1": {
      "ok": false,
      "at": "2026-12-05T21:48:44+03:00",
      "open": 30,
      "total": 30
    },
    "G2": {
      "ok": true,
      "at": "2026-12-05T22:04:16+03:00",
      "found": 4,
      "fixed": 3,
      "deferred": 1
    },
    "G3": {
      "ok": true,
      "at": "2026-12-05T22:06:35+03:00",
      "problems": 0
    }
  },
  "result": null
}
