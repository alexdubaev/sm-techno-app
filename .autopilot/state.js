window.STATE =
{
  "version": 2,
  "slug": "crm-orders-ux",
  "dir": "2026-12-04-crm-orders-ux--wip",
  "title": "Заявки менеджеров и снабжения: логика и UX на телефоне и десктопе",
  "mode": "semi",
  "depth": "normal",
  "tier": "T2",
  "briefFile": "2026-12-04-brief.md",
  "memoryFile": "AGENTS.md",
  "memoryOwner": "user",
  "skillDir": "C:/Users/Alexandr/.claude/skills/autopilot",
  "baseCommit": "f4d4086",
  "startedAt": "2026-12-04T10:26:04+03:00",
  "updatedAt": "2026-12-04T11:20:06+03:00",
  "finishedAt": null,
  "stages": [
    {
      "id": "preflight",
      "status": "done",
      "startedAt": "2026-12-04T10:26:04+03:00",
      "finishedAt": "2026-12-04T10:26:28+03:00"
    },
    {
      "id": "manifest",
      "status": "done",
      "startedAt": "2026-12-04T10:26:28+03:00",
      "finishedAt": "2026-12-04T10:26:57+03:00"
    },
    {
      "id": "briefing",
      "status": "done",
      "startedAt": "2026-12-04T10:26:57+03:00",
      "finishedAt": "2026-12-04T10:29:42+03:00"
    },
    {
      "id": "spec",
      "status": "done",
      "startedAt": "2026-12-04T10:29:42+03:00",
      "finishedAt": "2026-12-04T11:17:24+03:00"
    },
    {
      "id": "plan",
      "status": "active",
      "startedAt": "2026-12-04T11:17:24+03:00"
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
    "total": 17,
    "done": 0,
    "inTicket": 17,
    "inSpec": 0,
    "placeholder": 0,
    "deferred": 0,
    "dropped": 0
  },
  "tickets": [
    {
      "id": "01",
      "title": "Фундамент: статусы, непрочитанные, действия снабжения, примитивы стекла",
      "requirements": [
        "R01",
        "R02",
        "R09",
        "R10",
        "R17i",
        "A02"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "stock_sync_web/request_board.py",
        "stock_sync_web/request_supply.py",
        "stock_sync_web/request_notifications.py",
        "stock_sync_web/database.py",
        "tests/auth/test_request_*.py",
        "sm-techno-web/components/requests/request-status.ts",
        "sm-techno-web/components/requests/request-status-chip.tsx",
        "sm-techno-web/components/requests/use-request-filters.ts",
        "sm-techno-web/components/requests/use-request-data.ts",
        "sm-techno-web/components/crm/crm-sheet.tsx",
        "sm-techno-web/components/crm/crm-fab.tsx",
        "sm-techno-web/app/crm-surfaces.css",
        "sm-techno-web/components/supply/supply-api.ts",
        "sm-techno-web/tests/crm/request-status.test.ts",
        "sm-techno-web/tests/crm/request-filters.test.ts"
      ],
      "review": "да — фундамент",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "02",
      "title": "Стартовый экран заявок: список по срочности, фильтры в шторке, доска на десктопе",
      "requirements": [
        "R02",
        "R04",
        "R05",
        "R06",
        "R07",
        "R08",
        "R11",
        "R13"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "sm-techno-web/components/requests/request-board.tsx",
        "sm-techno-web/components/requests/requests-toolbar.tsx",
        "sm-techno-web/components/requests/request-list.tsx",
        "sm-techno-web/components/requests/request-kanban.tsx",
        "sm-techno-web/components/requests/requests-workspace.tsx",
        "sm-techno-web/components/requests/request-detail.tsx",
        "request-create-sheet.tsx",
        "request-board.tsx",
        "sm-techno-web/components/app-shell.tsx",
        "sm-techno-web/tests/e2e/request-board.spec.ts",
        "sm-techno-web/tests/e2e/desktop-requests.spec.ts",
        "sm-techno-web/tests/e2e/crm-company-parity.spec.ts",
        "sm-techno-web/tests/settings/request-access-loss.test.tsx",
        "sm-techno-web/tests/crm/requests-start*.test.tsx"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "03",
      "title": "Карточка заявки и переписка: один главный шаг, ответ на виду, действия снабжения",
      "requirements": [
        "R01",
        "R02",
        "R03",
        "R04",
        "R05",
        "R12",
        "R16i"
      ],
      "blockedBy": [
        "01",
        "02"
      ],
      "wave": 3,
      "zone": [
        "sm-techno-web/components/requests/request-detail.tsx",
        "sm-techno-web/components/requests/request-deal.tsx",
        "sm-techno-web/components/requests/mobile-request-header.tsx",
        "sm-techno-web/components/supply/request-chat.tsx",
        "sm-techno-web/components/supply/mobile-request-chat.tsx",
        "sm-techno-web/components/supply/use-visible-request-cursor.ts",
        "sm-techno-web/tests/e2e/request-supply.spec.ts",
        "sm-techno-web/tests/e2e/request-chat-history.spec.ts",
        "sm-techno-web/tests/crm/request-chat-participants.test.tsx",
        "sm-techno-web/tests/crm/request-detail*.test.tsx"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "04",
      "title": "Создание заявки и связь с карточкой клиента",
      "requirements": [
        "R02",
        "R03",
        "R11",
        "A01"
      ],
      "blockedBy": [
        "01",
        "02"
      ],
      "wave": 3,
      "zone": [
        "sm-techno-web/components/requests/request-create-sheet.tsx",
        "sm-techno-web/components/requests/new-client-request-link.tsx",
        "sm-techno-web/components/crm/client-requests-panel.tsx",
        "sm-techno-web/components/crm-workspace.tsx",
        "sm-techno-web/components/crm/mobile/mobile-client-detail.tsx",
        "sm-techno-web/tests/e2e/client-request-link.spec.ts",
        "sm-techno-web/tests/crm/request-create*.test.tsx"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "05",
      "title": "Раздел «Снабжение»: очередь «Свободные / Мои / Все в работе / Отвечено»",
      "requirements": [
        "R03",
        "R04",
        "R05",
        "R12",
        "R13",
        "R16i"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "sm-techno-web/components/supply/supply-workspace.tsx",
        "sm-techno-web/components/supply/supply-queue.tsx",
        "sm-techno-web/app/(crm-workspace)/supply/",
        "sm-techno-web/tests/e2e/supply-queue.spec.ts",
        "sm-techno-web/tests/crm/supply-queue*.test.tsx"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "06",
      "title": "«Требуют внимания», навигация и финальная полировка дизайна",
      "requirements": [
        "R10",
        "R13",
        "R14",
        "R15i",
        "R16i",
        "R17i"
      ],
      "blockedBy": [
        "02",
        "03",
        "04",
        "05"
      ],
      "wave": 4,
      "zone": [
        "sm-techno-web/components/crm/mobile/mobile-crm-home.tsx",
        "sm-techno-web/components/crm/crm-section-nav.tsx",
        "sm-techno-web/app/crm-surfaces.css",
        "sm-techno-web/tests/crm/mobile-attention.integration.test.tsx",
        "sm-techno-web/tests/e2e/crm-section-navigation.spec.ts",
        "sm-techno-web/tests/e2e/glassy-theme.spec.ts",
        ".autopilot/2026-12-04-crm-orders-ux--wip/design-review.md",
        ".autopilot/2026-12-04-crm-orders-ux--wip/screens/"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    }
  ],
  "tests": null,
  "debt": {
    "placeholders": [],
    "assumptions": [],
    "emptyEnv": []
  },
  "additions": [],
  "coverage": {
    "found": 5,
    "fixed": 5,
    "deferred": 0,
    "items": []
  },
  "concerns": [],
  "blind": null,
  "beats": [
    "2026-12-04T10:26:04+03:00",
    "2026-12-04T10:26:28+03:00",
    "2026-12-04T10:26:56+03:00",
    "2026-12-04T10:26:57+03:00",
    "2026-12-04T10:27:30+03:00",
    "2026-12-04T10:29:42+03:00",
    "2026-12-04T10:31:50+03:00",
    "2026-12-04T10:58:51+03:00",
    "2026-12-04T11:17:17+03:00",
    "2026-12-04T11:17:24+03:00",
    "2026-12-04T11:19:51+03:00",
    "2026-12-04T11:19:52+03:00",
    "2026-12-04T11:19:53+03:00",
    "2026-12-04T11:20:06+03:00"
  ],
  "rev": 16,
  "waiting": null,
  "waits": [
    {
      "kind": "briefing",
      "from": "2026-12-04T10:27:30+03:00",
      "to": "2026-12-04T10:29:42+03:00"
    },
    {
      "kind": "stop",
      "from": "2026-12-04T10:31:50+03:00",
      "to": "2026-12-04T10:58:51+03:00"
    }
  ],
  "log": [
    {
      "t": "2026-12-04T10:26:04+03:00",
      "k": "init"
    },
    {
      "t": "2026-12-04T10:26:28+03:00",
      "k": "stage",
      "id": "manifest",
      "act": "start"
    },
    {
      "t": "2026-12-04T10:26:57+03:00",
      "k": "stage",
      "id": "briefing",
      "act": "start"
    },
    {
      "t": "2026-12-04T10:27:30+03:00",
      "k": "ask",
      "kind": "briefing",
      "note": "4 вопроса — стартовый экран, видимость «мои», границы backend, эталон CRM"
    },
    {
      "t": "2026-12-04T10:29:42+03:00",
      "k": "answered",
      "kind": "briefing"
    },
    {
      "t": "2026-12-04T10:29:42+03:00",
      "k": "gate",
      "g": "G1",
      "ok": false,
      "open": 17,
      "total": 17
    },
    {
      "t": "2026-12-04T10:29:42+03:00",
      "k": "stage",
      "id": "spec",
      "act": "start"
    },
    {
      "t": "2026-12-04T10:31:50+03:00",
      "k": "ask",
      "kind": "stop",
      "note": "пауза по просьбе пользователя — продолжить со спецификации"
    },
    {
      "t": "2026-12-04T10:58:51+03:00",
      "k": "answered",
      "kind": "stop"
    },
    {
      "t": "2026-12-04T11:17:17+03:00",
      "k": "gate",
      "g": "G2",
      "ok": true,
      "found": 5,
      "fixed": 5,
      "deferred": 0
    },
    {
      "t": "2026-12-04T11:17:24+03:00",
      "k": "stage",
      "id": "plan",
      "act": "start"
    },
    {
      "t": "2026-12-04T11:19:51+03:00",
      "k": "tier",
      "v": "T2"
    },
    {
      "t": "2026-12-04T11:19:52+03:00",
      "k": "tickets",
      "n": 6
    },
    {
      "t": "2026-12-04T11:19:53+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    }
  ],
  "reqList": [
    {
      "id": "R01",
      "text": "«посмотрел как все устроено и проработал логику» (работа с заказами для менеджеров и снабжения)",
      "status": "in-ticket"
    },
    {
      "id": "R02",
      "text": "«и ошибки»",
      "status": "in-ticket"
    },
    {
      "id": "R03",
      "text": "«доработай ui/uix в мобильной ... версии чтоб все было интуитивно понятно»",
      "status": "in-ticket"
    },
    {
      "id": "R04",
      "text": "«и десктопной версии чтоб все было интуитивно понятно»",
      "status": "in-ticket"
    },
    {
      "id": "R05",
      "text": "«чтоб с этой системой было удобно работать с мобильного телефона»",
      "status": "in-ticket"
    },
    {
      "id": "R06",
      "text": "«стартовый экран заявок выглядит перегруженным информацией»",
      "status": "in-ticket"
    },
    {
      "id": "R07",
      "text": "«менеджер при старте должен сразу заявки видеть»",
      "status": "in-ticket"
    },
    {
      "id": "R08",
      "text": "«но и те фильтры которые есть тоже нужны для использования»",
      "status": "in-ticket"
    },
    {
      "id": "R09",
      "text": "«я разрешаю тебе менять все что посчитаешь нужным в интерфейсе»",
      "status": "in-ticket"
    },
    {
      "id": "R10",
      "text": "«главное чтоб наш стеклянный стиль оставался»",
      "status": "in-ticket"
    },
    {
      "id": "R11",
      "text": "«Должна сохранится связь создания заявки из карточки клиента»",
      "status": "in-ticket"
    },
    {
      "id": "R12",
      "text": "«ну и раздел для снабжения тоже проработай»",
      "status": "in-ticket"
    },
    {
      "id": "R13",
      "text": "«бери лучшие наработки ведущих crm систем»",
      "status": "in-ticket"
    },
    {
      "id": "R14",
      "text": "«используй для этого все нужные доступные тебе скиллы»",
      "status": "in-ticket"
    },
    {
      "id": "R15i",
      "text": "(подразумевается) «заказы» в задаче — это раздел «Заявки» CRM (не заказы 1С)",
      "status": "in-ticket"
    },
    {
      "id": "R16i",
      "text": "(подразумевается) менеджер и снабжение видят каждый свою работу и свои действия",
      "status": "in-ticket"
    },
    {
      "id": "R17i",
      "text": "(подразумевается) существующие данные, права, API и логика остатков/счетов/1С не ломаются (AGENTS.md)",
      "status": "in-ticket"
    }
  ],
  "gates": {
    "G1": {
      "ok": false,
      "at": "2026-12-04T10:29:42+03:00",
      "open": 17,
      "total": 17
    },
    "G2": {
      "ok": true,
      "at": "2026-12-04T11:17:17+03:00",
      "found": 5,
      "fixed": 5,
      "deferred": 0
    },
    "G3": {
      "ok": true,
      "at": "2026-12-04T11:19:53+03:00",
      "problems": 0
    }
  },
  "result": null
}
