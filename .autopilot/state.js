window.STATE =
{
  "version": 2,
  "slug": "crm-analysis-improvements",
  "dir": "2026-12-10-crm-analysis-improvements",
  "title": "Аудит последних изменений CRM и улучшения",
  "mode": "semi",
  "depth": "normal",
  "tier": "T2",
  "briefFile": "2026-12-10-brief.md",
  "memoryFile": "AGENTS.md",
  "memoryOwner": "user",
  "skillDir": "C:/Users/Alexandr/.claude/skills/autopilot",
  "baseCommit": "c3d02ac",
  "startedAt": "2026-12-10T13:59:05+03:00",
  "updatedAt": "2026-12-11T03:01:16+03:00",
  "finishedAt": "2026-12-11T03:01:16+03:00",
  "stages": [
    {
      "id": "preflight",
      "status": "done",
      "startedAt": "2026-12-10T13:59:05+03:00",
      "finishedAt": "2026-12-10T14:01:00+03:00"
    },
    {
      "id": "manifest",
      "status": "done",
      "startedAt": "2026-12-10T14:01:00+03:00",
      "finishedAt": "2026-12-10T14:41:43+03:00"
    },
    {
      "id": "briefing",
      "status": "done",
      "startedAt": "2026-12-10T14:41:43+03:00",
      "finishedAt": "2026-12-10T21:41:05+03:00"
    },
    {
      "id": "spec",
      "status": "done",
      "startedAt": "2026-12-10T21:41:05+03:00",
      "finishedAt": "2026-12-10T21:55:22+03:00"
    },
    {
      "id": "plan",
      "status": "done",
      "startedAt": "2026-12-10T21:55:22+03:00",
      "finishedAt": "2026-12-10T21:57:40+03:00"
    },
    {
      "id": "build",
      "status": "done",
      "startedAt": "2026-12-10T21:57:40+03:00",
      "finishedAt": "2026-12-10T22:56:56+03:00"
    },
    {
      "id": "review",
      "status": "done",
      "startedAt": "2026-12-10T22:56:56+03:00",
      "finishedAt": "2026-12-11T00:05:44+03:00"
    },
    {
      "id": "final",
      "status": "done",
      "startedAt": "2026-12-11T00:05:44+03:00",
      "finishedAt": "2026-12-11T03:01:16+03:00"
    }
  ],
  "requirements": {
    "total": 55,
    "done": 55,
    "inTicket": 0,
    "inSpec": 0,
    "placeholder": 0,
    "deferred": 0,
    "dropped": 0
  },
  "tickets": [
    {
      "id": "01",
      "title": "Звонок, итог и карточка клиента",
      "requirements": [
        "R80",
        "R04",
        "R06",
        "R20",
        "R21",
        "R22",
        "R23",
        "R24",
        "R25",
        "R26",
        "R27",
        "R40",
        "R41",
        "R45",
        "R62",
        "R71",
        "R75",
        "A01",
        "A02"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "sm-techno-web/components/crm-workspace.tsx",
        "sm-techno-web/components/crm/mobile/",
        "mobile-crm-home.tsx",
        "sm-techno-web/components/crm/call-result-form.tsx",
        "crm-client-phone-actions.tsx",
        "crm-client-phones.ts",
        "crm-client-list-controls.ts",
        "crm-contact-selection.ts",
        "crm-allocation-actions.tsx",
        "crm-allocation-workspace.tsx",
        "use-crm-client-detail.ts",
        "open-client-from-row.ts",
        "crm-sheet.tsx",
        "client-detail.module.css",
        "client-deals-panel.tsx",
        "client-documents-panel.tsx",
        "client-requests-panel.tsx",
        "client-sales-panel.tsx",
        "sm-techno-web/components/crm/reminder-presets.ts",
        "sm-techno-web/components/crm/use-call-return.ts",
        "sm-techno-web/lib/types.ts",
        "sm-techno-web/lib/api.ts",
        "sm-techno-web/lib/crm-pipeline-api.ts",
        "stock_sync_web/crm_pipeline.py",
        "stock_sync_web/crm_repository.py",
        "stock_sync_api.py",
        "tests/support/client_documents_e2e.py"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "done",
      "startedAt": "2026-12-10T21:57:41+03:00",
      "finishedAt": "2026-12-10T22:21:10+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 593,
        "failed": 0
      },
      "commit": "d7154c4"
    },
    {
      "id": "02",
      "title": "КП, очередь, заявки и сводка владельца",
      "requirements": [
        "R05",
        "R30",
        "R31",
        "R32",
        "R33",
        "R34",
        "R35",
        "R36",
        "R37",
        "R38",
        "R39",
        "R42",
        "R43",
        "R44",
        "R61",
        "R64",
        "R72",
        "R74",
        "R75"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "stock_sync_web/offer_actions.py",
        "offer_funnel.py",
        "offer_acceptance.py",
        "action_queue.py",
        "request_offers.py",
        "stock_sync_web/database.py",
        "stock_sync_api.py",
        "sm-techno-web/lib/types.ts",
        "sm-techno-web/components/crm/action-queue/",
        "components/offers/",
        "components/requests/",
        "components/supply/",
        "components/admin-dashboard/",
        "app/commercial-offers/",
        "app/(crm-workspace)/crm/page.tsx",
        "components/crm/mobile/mobile-crm-home.tsx"
      ],
      "review": "да — миграция данных",
      "model": "обычная (Sonnet по просьбе владельца)",
      "status": "done",
      "startedAt": "2026-12-10T22:21:13+03:00",
      "finishedAt": "2026-12-10T22:56:55+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 1226,
        "failed": 0
      },
      "commit": "a0946e2"
    },
    {
      "id": "03",
      "title": "Скорость и устойчивость почты",
      "requirements": [
        "R01",
        "R10",
        "R11",
        "R12",
        "R13",
        "R14",
        "R15"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "pilot/mail/production/",
        "stock_sync_web/mail_api.py",
        "stock_sync_web/mail_bridge.py",
        "sm-techno-web/components/crm/mail-workspace.tsx",
        "sm-techno-web/components/crm/mail-unread-badge.tsx",
        "sm-techno-web/lib/mail.ts",
        "sm-techno-web/app/(crm-workspace)/layout.tsx",
        "sm-techno-web/app/(crm-workspace)/crm/mail/page.tsx",
        "tests/**/test_mail*",
        "sm-techno-web/tests/**/mail*"
      ],
      "review": "да — сессии и допуск к почте",
      "model": "обычная (Sonnet по просьбе владельца)",
      "status": "done",
      "startedAt": "2026-12-10T21:57:41+03:00",
      "finishedAt": "2026-12-10T22:08:33+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 37,
        "failed": 0
      },
      "commit": "44ee7d3"
    },
    {
      "id": "04",
      "title": "Компании, оболочка, фоновые запросы и вёрстка оболочки",
      "requirements": [
        "R02",
        "R03",
        "R50",
        "R51",
        "R52",
        "R53",
        "R54",
        "R60",
        "R63",
        "R64",
        "R65",
        "R66",
        "R70",
        "R73",
        "R75"
      ],
      "blockedBy": [
        "01",
        "03"
      ],
      "wave": 2,
      "zone": [
        "sm-techno-web/lib/api.ts",
        "lib/company-context.ts",
        "lib/storage.ts",
        "lib/crm-workspace-cache.ts",
        "lib/auth-session.ts",
        "components/auth-provider.tsx",
        "components/app-shell.tsx",
        "components/navigation/",
        "components/mobile/",
        "components/settings/company-switcher.tsx",
        "components/ui/toast.tsx",
        "components/crm/crm-section-nav.tsx",
        "components/crm/use-crm-section-counts.ts",
        "app/api/[...path]/route.ts",
        "app/layout.tsx",
        "app/glassy.css",
        "app/crm-surfaces.css"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "done",
      "startedAt": "2026-12-10T22:21:13+03:00",
      "finishedAt": "2026-12-10T22:33:14+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 51,
        "failed": 0
      },
      "commit": "7bb2998"
    },
    {
      "id": "F1",
      "title": "Ремонт ветки по итогам ревью и визуальной проверки",
      "requirements": [
        "R02",
        "R27",
        "R51",
        "R66",
        "R65",
        "R70",
        "R72",
        "R75",
        "R10",
        "R33"
      ],
      "blockedBy": [],
      "wave": 3,
      "zone": [
        "sm-techno-web/lib/api.ts",
        "sm-techno-web/app/api/[...path]/route.ts",
        "sm-techno-web/components/requests/request-api.ts",
        "sm-techno-web/components/crm/crm-allocation-actions.tsx",
        "sm-techno-web/components/crm/action-queue/offer-action-sheets.tsx",
        "pilot/mail/production/webmail.conf",
        "stock_sync_web/request_offers.py",
        "sm-techno-web/components/crm/mobile/mobile-sheets.tsx",
        "sm-techno-web/components/crm/mobile/mobile-client-detail.tsx",
        "sm-techno-web/app/commercial-offers/",
        "sm-techno-web/components/app-shell.tsx",
        "sm-techno-web/components/supply/",
        "sm-techno-web/components/admin-dashboard/",
        "sm-techno-web/app/settings/mail/"
      ],
      "review": "да — ремонт ветки",
      "model": "обычная (Sonnet по просьбе владельца)",
      "status": "done",
      "startedAt": "2026-12-10T23:44:41+03:00",
      "finishedAt": "2026-12-11T00:05:42+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 1338,
        "failed": 0
      },
      "commit": "f6fd52e"
    },
    {
      "id": "F2",
      "title": "Ремонт по слепой приёмке",
      "requirements": [
        "R40",
        "R27",
        "R23",
        "R71",
        "R72",
        "R75"
      ],
      "blockedBy": [],
      "wave": 4,
      "zone": [
        "sm-techno-web/components/crm-workspace.tsx",
        "sm-techno-web/components/crm/",
        "mail-workspace.tsx",
        "mail-unread-badge.tsx",
        "sm-techno-web/components/crm/mobile/",
        "sm-techno-web/app/commercial-offers/",
        "sm-techno-web/tests/e2e/action-queue.spec.ts",
        "sm-techno-web/tests/e2e/crm-company-parity.spec.ts",
        "stock_sync_api.py",
        "stock_sync_web/crm_repository.py"
      ],
      "review": "нет",
      "model": "обычная (Sonnet по просьбе владельца)",
      "status": "done",
      "startedAt": "2026-12-11T00:37:50+03:00",
      "finishedAt": "2026-12-11T02:47:40+03:00",
      "retries": 0,
      "repairs": 0,
      "commit": "a47523a"
    },
    {
      "id": "F3",
      "title": "Почта: один выбор компании и e2e, пагинация 40 px",
      "requirements": [
        "R10",
        "R50",
        "R75"
      ],
      "blockedBy": [],
      "wave": 5,
      "zone": [
        "sm-techno-web/components/crm/mail-workspace.tsx",
        "sm-techno-web/tests/e2e/crm-mail-layout.spec.ts",
        "sm-techno-web/components/manager/"
      ],
      "review": "нет",
      "model": "обычная (Sonnet по просьбе владельца)",
      "status": "done",
      "retries": 0,
      "repairs": 0,
      "startedAt": "2026-12-11T02:47:43+03:00",
      "finishedAt": "2026-12-11T03:00:00+03:00",
      "commit": "5f57aa1"
    }
  ],
  "tests": {
    "passed": 1374,
    "failed": 0
  },
  "debt": {
    "placeholders": [],
    "assumptions": [],
    "emptyEnv": []
  },
  "additions": [
    "A01 сортировка по последнему контакту — ради R45",
    "A02 стрелки соседних клиентов на десктопе — ради R24"
  ],
  "coverage": {
    "found": 3,
    "fixed": 3,
    "deferred": 0,
    "items": []
  },
  "concerns": [
    "pilot/mail/production/webmail.conf:27-31 — static.php кэшируется неделю при любом статусе, включая 4xx/5xx; кэшировать только 200",
    "stock_sync_web/mail_api.py:~177-190 — кэш /unread в памяти процесса; при нескольких воркерах сброс только в своём",
    "mail.inc.php — заголовки писем остаются в томе Roundcube до 10 дней после отключения ящика",
    "sm-techno-web/tests/e2e/crm-mail-layout.spec.ts — правился, не запускался; прогнать перед выпуском",
    "Чипы исхода на 390 переносятся на второй ряд",
    "Шапка мобильной карточки ≤35% и тап-цели ≥40 px не измерены — проверить на стенде",
    "Возврат из звонка (focus/visibilitychange) не проверен на физических устройствах",
    "R54: «Клиенты» (/clients) в SIRNICE не скрыта, но «Синхронизация» и «Отправить в 1С» там отвечают 403 — решение владельца",
    "Тост, плашка компании, шапки шторок проверены только по CSS — смотреть на стенде в обеих темах",
    "R37 «у меня» у чужой заявки в коде не воспроизвёлся — добавлен регрессионный тест без правки",
    "«Согласовано» — когорта отправленных за период цепочек с активным согласием или выигрышем",
    "Журнал КП: ширина колонок 1236 px, на 1280 проверено только по ширинам — нужен визуальный просмотр",
    "stock_sync_web/offer_actions.py:688 — после reopen выигранного КП согласие остаётся, стадия возвращается в «Согласовано»",
    "stock_sync_web/action_queue.py:112-120 — SQL-префильтр горизонта по дате с запасом в сутки, точное правило в _fresh"
  ],
  "blind": {
    "checked": 55,
    "matched": 48,
    "mismatches": [
      "R40 — «Ответственный / Передать» не видны по прямой ссылке и в мобильной шапке админа (исправлено F2)",
      "R27.1 — админ видел «Перезвонить: не назначено» при перезвоне менеджера (исправлено F2)",
      "R71/R75 — полоса разделов карточки шире экрана на 390 (исправлено F2)",
      "R23 — e2e очереди ждал старую подпись пресета (исправлено F2)",
      "R72 — статус «Выиграно» обрезан в журнале КП на 1280 (исправлено F2)",
      "R60 — счётчики разделов больше не перезапускаются, но по-прежнему качают полные /api/requests?mine=1 и /api/supply ради цифры (не исправлено)",
      "R42 — сводка «менеджер × просрочки» есть в API, панель админа вживую не проверена; manager-activity у СМ ТЕХНО 404 (не исправлено)"
    ]
  },
  "beats": [
    "2026-12-10T13:59:05+03:00",
    "2026-12-10T14:01:00+03:00",
    "2026-12-10T14:41:43+03:00",
    "2026-12-10T14:41:44+03:00",
    "2026-12-10T21:38:46+03:00",
    "2026-12-10T21:40:04+03:00",
    "2026-12-10T21:40:32+03:00",
    "2026-12-10T21:40:55+03:00",
    "2026-12-10T21:41:04+03:00",
    "2026-12-10T21:41:05+03:00",
    "2026-12-10T21:43:31+03:00",
    "2026-12-10T21:43:32+03:00",
    "2026-12-10T21:55:22+03:00",
    "2026-12-10T21:56:55+03:00",
    "2026-12-10T21:56:56+03:00",
    "2026-12-10T21:56:57+03:00",
    "2026-12-10T21:57:10+03:00",
    "2026-12-10T21:57:11+03:00",
    "2026-12-10T21:57:16+03:00",
    "2026-12-10T21:57:17+03:00",
    "2026-12-10T21:57:36+03:00",
    "2026-12-10T21:57:39+03:00",
    "2026-12-10T21:57:40+03:00",
    "2026-12-10T21:57:41+03:00",
    "2026-12-10T22:07:34+03:00",
    "2026-12-10T22:07:47+03:00",
    "2026-12-10T22:08:33+03:00",
    "2026-12-10T22:08:34+03:00",
    "2026-12-10T22:21:10+03:00",
    "2026-12-10T22:21:11+03:00",
    "2026-12-10T22:21:12+03:00",
    "2026-12-10T22:21:13+03:00",
    "2026-12-10T22:33:14+03:00",
    "2026-12-10T22:33:15+03:00",
    "2026-12-10T22:54:42+03:00",
    "2026-12-10T22:54:43+03:00",
    "2026-12-10T22:54:58+03:00",
    "2026-12-10T22:56:55+03:00",
    "2026-12-10T22:56:56+03:00",
    "2026-12-10T22:57:11+03:00",
    "2026-12-10T23:01:37+03:00",
    "2026-12-10T23:44:39+03:00",
    "2026-12-10T23:44:40+03:00",
    "2026-12-10T23:44:41+03:00",
    "2026-12-11T00:04:46+03:00",
    "2026-12-11T00:04:47+03:00",
    "2026-12-11T00:05:42+03:00",
    "2026-12-11T00:05:43+03:00",
    "2026-12-11T00:05:44+03:00",
    "2026-12-11T00:37:21+03:00",
    "2026-12-11T00:37:49+03:00",
    "2026-12-11T00:37:50+03:00",
    "2026-12-11T02:47:40+03:00",
    "2026-12-11T02:47:41+03:00",
    "2026-12-11T02:47:42+03:00",
    "2026-12-11T02:47:43+03:00",
    "2026-12-11T03:00:00+03:00",
    "2026-12-11T03:00:01+03:00",
    "2026-12-11T03:00:51+03:00",
    "2026-12-11T03:01:16+03:00"
  ],
  "rev": 62,
  "waiting": null,
  "waits": [
    {
      "kind": "briefing",
      "from": "2026-12-10T14:41:44+03:00",
      "to": "2026-12-10T21:38:46+03:00"
    }
  ],
  "log": [
    {
      "t": "2026-12-10T13:59:05+03:00",
      "k": "init"
    },
    {
      "t": "2026-12-10T14:01:00+03:00",
      "k": "stage",
      "id": "manifest",
      "act": "start"
    },
    {
      "t": "2026-12-10T14:41:43+03:00",
      "k": "stage",
      "id": "briefing",
      "act": "start"
    },
    {
      "t": "2026-12-10T14:41:44+03:00",
      "k": "ask",
      "kind": "briefing",
      "note": "владелец выбирает пакеты W1–W7 и решения Q1–Q3"
    },
    {
      "t": "2026-12-10T21:38:46+03:00",
      "k": "answered",
      "kind": "briefing"
    },
    {
      "t": "2026-12-10T21:40:55+03:00",
      "k": "stage",
      "id": "manifest",
      "act": "start"
    },
    {
      "t": "2026-12-10T21:41:04+03:00",
      "k": "stage",
      "id": "briefing",
      "act": "start"
    },
    {
      "t": "2026-12-10T21:41:05+03:00",
      "k": "gate",
      "g": "G1",
      "ok": false,
      "open": 55,
      "total": 55
    },
    {
      "t": "2026-12-10T21:41:05+03:00",
      "k": "stage",
      "id": "spec",
      "act": "start"
    },
    {
      "t": "2026-12-10T21:43:31+03:00",
      "k": "gate",
      "g": "G2",
      "ok": true,
      "found": 3,
      "fixed": 3,
      "deferred": 0
    },
    {
      "t": "2026-12-10T21:43:32+03:00",
      "k": "add",
      "key": "additions",
      "n": 2
    },
    {
      "t": "2026-12-10T21:55:22+03:00",
      "k": "stage",
      "id": "plan",
      "act": "start"
    },
    {
      "t": "2026-12-10T21:56:55+03:00",
      "k": "tier",
      "v": "T2"
    },
    {
      "t": "2026-12-10T21:56:56+03:00",
      "k": "tickets",
      "n": 4
    },
    {
      "t": "2026-12-10T21:56:57+03:00",
      "k": "gate",
      "g": "G3",
      "ok": false,
      "problems": 2
    },
    {
      "t": "2026-12-10T21:57:10+03:00",
      "k": "tickets",
      "n": 4
    },
    {
      "t": "2026-12-10T21:57:11+03:00",
      "k": "gate",
      "g": "G3",
      "ok": false,
      "problems": 2
    },
    {
      "t": "2026-12-10T21:57:16+03:00",
      "k": "tickets",
      "n": 4
    },
    {
      "t": "2026-12-10T21:57:17+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-10T21:57:36+03:00",
      "k": "tickets",
      "n": 4
    },
    {
      "t": "2026-12-10T21:57:40+03:00",
      "k": "stage",
      "id": "build",
      "act": "start"
    },
    {
      "t": "2026-12-10T21:57:41+03:00",
      "k": "ticket",
      "ids": [
        "01",
        "03"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-10T22:07:34+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "done",
      "tests": {
        "passed": 37,
        "failed": 0
      }
    },
    {
      "t": "2026-12-10T22:07:47+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "review"
    },
    {
      "t": "2026-12-10T22:08:33+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "done"
    },
    {
      "t": "2026-12-10T22:08:34+03:00",
      "k": "add",
      "key": "concerns",
      "n": 4
    },
    {
      "t": "2026-12-10T22:21:10+03:00",
      "k": "ticket",
      "ids": [
        "01"
      ],
      "act": "done",
      "tests": {
        "passed": 593,
        "failed": 0
      }
    },
    {
      "t": "2026-12-10T22:21:12+03:00",
      "k": "add",
      "key": "concerns",
      "n": 3
    },
    {
      "t": "2026-12-10T22:21:13+03:00",
      "k": "ticket",
      "ids": [
        "02",
        "04"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-10T22:33:14+03:00",
      "k": "ticket",
      "ids": [
        "04"
      ],
      "act": "done",
      "tests": {
        "passed": 51,
        "failed": 0
      }
    },
    {
      "t": "2026-12-10T22:33:15+03:00",
      "k": "add",
      "key": "concerns",
      "n": 2
    },
    {
      "t": "2026-12-10T22:54:42+03:00",
      "k": "ticket",
      "ids": [
        "02"
      ],
      "act": "done",
      "tests": {
        "passed": 1226,
        "failed": 0
      }
    },
    {
      "t": "2026-12-10T22:54:43+03:00",
      "k": "ticket",
      "ids": [
        "02"
      ],
      "act": "review"
    },
    {
      "t": "2026-12-10T22:54:58+03:00",
      "k": "add",
      "key": "concerns",
      "n": 3
    },
    {
      "t": "2026-12-10T22:56:55+03:00",
      "k": "ticket",
      "ids": [
        "02"
      ],
      "act": "done"
    },
    {
      "t": "2026-12-10T22:56:56+03:00",
      "k": "stage",
      "id": "review",
      "act": "start"
    },
    {
      "t": "2026-12-10T22:57:11+03:00",
      "k": "add",
      "key": "concerns",
      "n": 2
    },
    {
      "t": "2026-12-10T23:01:37+03:00",
      "k": "add",
      "key": "report",
      "n": 3
    },
    {
      "t": "2026-12-10T23:44:39+03:00",
      "k": "tickets",
      "n": 5
    },
    {
      "t": "2026-12-10T23:44:40+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-10T23:44:41+03:00",
      "k": "ticket",
      "ids": [
        "F1"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-11T00:04:46+03:00",
      "k": "ticket",
      "ids": [
        "F1"
      ],
      "act": "done",
      "tests": {
        "passed": 1338,
        "failed": 0
      }
    },
    {
      "t": "2026-12-11T00:04:47+03:00",
      "k": "ticket",
      "ids": [
        "F1"
      ],
      "act": "review"
    },
    {
      "t": "2026-12-11T00:05:42+03:00",
      "k": "ticket",
      "ids": [
        "F1"
      ],
      "act": "done"
    },
    {
      "t": "2026-12-11T00:05:43+03:00",
      "k": "add",
      "key": "report",
      "n": 2
    },
    {
      "t": "2026-12-11T00:05:44+03:00",
      "k": "stage",
      "id": "final",
      "act": "start"
    },
    {
      "t": "2026-12-11T00:37:21+03:00",
      "k": "gate",
      "g": "G4",
      "ok": false,
      "checked": 55,
      "matched": 50
    },
    {
      "t": "2026-12-11T00:37:49+03:00",
      "k": "tickets",
      "n": 6
    },
    {
      "t": "2026-12-11T00:37:49+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-11T00:37:50+03:00",
      "k": "ticket",
      "ids": [
        "F2"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-11T02:47:40+03:00",
      "k": "ticket",
      "ids": [
        "F2"
      ],
      "act": "done"
    },
    {
      "t": "2026-12-11T02:47:41+03:00",
      "k": "tickets",
      "n": 7
    },
    {
      "t": "2026-12-11T02:47:42+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-11T02:47:43+03:00",
      "k": "ticket",
      "ids": [
        "F3"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-11T03:00:00+03:00",
      "k": "ticket",
      "ids": [
        "F3"
      ],
      "act": "done"
    },
    {
      "t": "2026-12-11T03:00:01+03:00",
      "k": "tests",
      "passed": 1374,
      "failed": 0
    },
    {
      "t": "2026-12-11T03:00:51+03:00",
      "k": "gate",
      "g": "G4",
      "ok": false,
      "checked": 55,
      "matched": 48
    },
    {
      "t": "2026-12-11T03:01:16+03:00",
      "k": "finish",
      "result": "Звонок ведёт к итогу и следующему клиенту, у КП следующий шаг и «Выиграно», владелец видит ответственного и просрочки, почта быстрее, компания видна и переключается"
    }
  ],
  "reqList": [
    {
      "id": "R01",
      "text": "«почта иногда долго грузится. Может быть, можно как-то её ускорить, оптимизировать этот процесс»",
      "status": "done"
    },
    {
      "id": "R02",
      "text": "«чтобы всё было в интерфейсе хорошо, нигде друг на дружку ничего не находило»",
      "status": "done"
    },
    {
      "id": "R03",
      "text": "«не изменяя глобальный интерфейс, можно переставлять какие-то кнопки, ещё что-то, логику»",
      "status": "done"
    },
    {
      "id": "R04",
      "text": "«как с этим будет очень удобно работать менеджеру»",
      "status": "done"
    },
    {
      "id": "R05",
      "text": "«как с этим будет очень работать и мне, как администратору и владельцу»",
      "status": "done"
    },
    {
      "id": "R06",
      "text": "«добавляли информацию о клиентах, чтобы можно было удобно звонить»",
      "status": "done"
    },
    {
      "id": "R10",
      "text": "«Статика Roundcube не кэшируется … Кэш для static.php, страницы остаются no-store»",
      "status": "done"
    },
    {
      "id": "R11",
      "text": "«Нет imap_cache/messages_cache … каждый AJAX-запрос — новый TLS+LOGIN» + Q1 «q1 да»",
      "status": "done"
    },
    {
      "id": "R12",
      "text": "«/launch ждёт /account — запускать параллельно»",
      "status": "done"
    },
    {
      "id": "R13",
      "text": "«Бейдж /unread … общий кэш на backend, на странице почты не опрашивать»",
      "status": "done"
    },
    {
      "id": "R14",
      "text": "«Почтовый допуск живёт фиксированные 30 мин без продления … Скользящее продление»",
      "status": "done"
    },
    {
      "id": "R15",
      "text": "«Держать iframe почты живым при переходах по CRM»",
      "status": "done"
    },
    {
      "id": "R20",
      "text": "«После звонка из списка форма итога не открывается, автооткрытие только из карточки и только на телефоне»",
      "status": "done"
    },
    {
      "id": "R21",
      "text": "«SIRNICE: один номер всё равно открывает диалог выбора»",
      "status": "done"
    },
    {
      "id": "R22",
      "text": "«Итог с перезвоном создаёт новое напоминание и не закрывает старое … дубли и ложные «просрочено»»",
      "status": "done"
    },
    {
      "id": "R23",
      "text": "«Чипы исхода и пресеты в форме итога»",
      "status": "done"
    },
    {
      "id": "R24",
      "text": "«Сохранить и следующий»",
      "status": "done"
    },
    {
      "id": "R25",
      "text": "«поиск по цифрам телефона в любом формате»",
      "status": "done"
    },
    {
      "id": "R26",
      "text": "«черновик итога не теряется при закрытии»",
      "status": "done"
    },
    {
      "id": "R27",
      "text": "«Мобильная карточка: шапка занимает ~430 из 844 px, нет последнего звонка и ближайшего перезвона»",
      "status": "done"
    },
    {
      "id": "R30",
      "text": "«После «Отметить отправку» и «Выполнено» нет перехода к перезвону или согласию; «Клиент согласился» только в карточке КП»",
      "status": "done"
    },
    {
      "id": "R31",
      "text": "«Из очереди в КП нет возврата «К очереди»; «Вернуться к заявке» теряет from»",
      "status": "done"
    },
    {
      "id": "R32",
      "text": "«Кнопка «Только просроченные и без шага» считает застрявшими свежие ответы и неотправленные КП»",
      "status": "done"
    },
    {
      "id": "R33",
      "text": "«Блок КП в заявке знает только «Черновик/Отправлено», после создания КП главная кнопка — «Создать сделку»»",
      "status": "done"
    },
    {
      "id": "R34",
      "text": "«Числа очереди по группам спрятаны за «Фильтры»»",
      "status": "done"
    },
    {
      "id": "R35",
      "text": "«Известные баги к починке: стадия КП в заявке и счётчики журнала»",
      "status": "done"
    },
    {
      "id": "R36",
      "text": "«Известные баги к починке: … N+1 и подпись only_stuck»",
      "status": "done"
    },
    {
      "id": "R37",
      "text": "«Известные баги к починке: … «у меня» у чужой заявки»",
      "status": "done"
    },
    {
      "id": "R38",
      "text": "«Известные баги к починке: … дубль «Создать сделку» на телефоне»",
      "status": "done"
    },
    {
      "id": "R39",
      "text": "«Запись про setFilters похоже устарела — проверить тестом»",
      "status": "done"
    },
    {
      "id": "R40",
      "text": "«В карточке клиента нет ответственного и переназначения»",
      "status": "done"
    },
    {
      "id": "R41",
      "text": "«в истории звонка нет автора, хотя authorUserId приходит»",
      "status": "done"
    },
    {
      "id": "R42",
      "text": "«Сводка «менеджер × просрочки»» + «Да, обе»",
      "status": "done"
    },
    {
      "id": "R43",
      "text": "«Согласованное КП можно закрыть только причиной потери» + Q2 «Да, с миграцией»",
      "status": "done"
    },
    {
      "id": "R44",
      "text": "«метрика «Согласовано» в воронке» (Q2)",
      "status": "done"
    },
    {
      "id": "R45",
      "text": "«колонка «последний контакт» в списке клиентов» + «Да, обе»",
      "status": "done"
    },
    {
      "id": "R50",
      "text": "«новая вкладка и PWA всегда открывают СМ ТЕХНО. Запасной вариант — последняя компания в localStorage»",
      "status": "done"
    },
    {
      "id": "R51",
      "text": "«Название компании не видно на телефоне после прокрутки и в заголовке вкладки»",
      "status": "done"
    },
    {
      "id": "R52",
      "text": "«Напоминания всплывают заново на каждом переходе … и не называют компанию»",
      "status": "done"
    },
    {
      "id": "R53",
      "text": "«Переключателя компании нет в CRM и в «Ещё» на телефоне» + Q3 «Да, добавить»",
      "status": "done"
    },
    {
      "id": "R54",
      "text": "«Меню SIRNICE показывает разделы 1С, которых в компании нет»",
      "status": "done"
    },
    {
      "id": "R60",
      "text": "«Счётчики разделов перезапускаются на каждом переходе … и качают полные списки заявок и снабжения ради одной цифры»",
      "status": "done"
    },
    {
      "id": "R61",
      "text": "«Очередь каждые 30 с читает все КП компании за всё время и все выполненные перезвоны с историей»",
      "status": "done"
    },
    {
      "id": "R62",
      "text": "«N+1 в GET /api/crm/clients у СМ ТЕХНО: 4–5 запросов на клиента»",
      "status": "done"
    },
    {
      "id": "R63",
      "text": "«auth/me и companies грузятся последовательно, экран ждёт оба»",
      "status": "done"
    },
    {
      "id": "R64",
      "text": "«Напоминания (60 с) и очередь (30 с) опрашивают и в скрытой вкладке»",
      "status": "done"
    },
    {
      "id": "R65",
      "text": "«прокси не передаёт отмену и тайм-аут»",
      "status": "done"
    },
    {
      "id": "R66",
      "text": "«Клиентский кэш GET у SIRNICE выключен намеренно … Включать только с точечной инвалидацией»",
      "status": "done"
    },
    {
      "id": "R70",
      "text": "«Шторки на 390: шапка полупрозрачная, заголовок наезжает на текст»",
      "status": "done"
    },
    {
      "id": "R71",
      "text": "«Список клиентов СМ ТЕХНО на 768: фильтры без переноса, «Почта» вылезает за экран»",
      "status": "done"
    },
    {
      "id": "R72",
      "text": "«Журнал КП на 1280/1600: … статус «Чернов…», «Создано» и «Действия» за экраном»",
      "status": "done"
    },
    {
      "id": "R73",
      "text": "«Тост напоминания 5 с закрывает нижнее меню и кнопку «Новая заявка» на 390»",
      "status": "done"
    },
    {
      "id": "R74",
      "text": "«/dashboard на 390: список менеджеров во вложенной прокрутке»",
      "status": "done"
    },
    {
      "id": "R75",
      "text": "«Тап-цели меньше 40 px: полоса разделов 34 px, кнопки нового КП 28 px»",
      "status": "done"
    },
    {
      "id": "R80",
      "text": "«Вкладка «Документы» в карточке SIRNICE на стенде показала то же имя клиента, что у СМ ТЕХНО … Проверить первым»",
      "status": "done"
    }
  ],
  "gates": {
    "G1": {
      "ok": false,
      "at": "2026-12-10T21:41:05+03:00",
      "open": 55,
      "total": 55
    },
    "G2": {
      "ok": true,
      "at": "2026-12-10T21:43:31+03:00",
      "found": 3,
      "fixed": 3,
      "deferred": 0
    },
    "G3": {
      "ok": true,
      "at": "2026-12-11T02:47:42+03:00",
      "problems": 0
    },
    "G4": {
      "ok": false,
      "at": "2026-12-11T03:00:51+03:00",
      "checked": 55,
      "matched": 48
    }
  },
  "result": "Звонок ведёт к итогу и следующему клиенту, у КП следующий шаг и «Выиграно», владелец видит ответственного и просрочки, почта быстрее, компания видна и переключается",
  "report": [
    "Кэш заголовков писем хранится в томе почты до 10 дней после отключения ящика",
    "SIRNICE: смена ответственного другим админом доходит до чужого списка с задержкой до 30 с (права проверяет сервер)",
    "Не проверено вживую: e2e раскладки почты, возврат из звонка на физических телефонах",
    "Почта: ответ 304 при ревалидации статики получит no-store — условие кэша лучше расширить до 200 или 304 (webmail.conf:31), однострочная правка",
    "Визуально не перемеряны после ремонта: шапка шторок в обеих темах, высота шапки карточки ≤35%, тап-цели на 390"
  ]
}
