window.STATE =
{
  "version": 2,
  "slug": "mobile-crm",
  "dir": "2026-12-03-mobile-crm--wip",
  "title": "Мобильная CRM — обзор, этапы и заявка",
  "mode": "semi",
  "depth": "normal",
  "tier": null,
  "briefFile": "2026-12-03-brief.md",
  "memoryFile": "AGENTS.md",
  "memoryOwner": "user",
  "skillDir": "C:/Users/Alexandr/.codex/skills/autopilot",
  "baseCommit": null,
  "startedAt": "2026-12-03T19:27:46+03:00",
  "updatedAt": "2026-12-03T19:38:35+03:00",
  "finishedAt": null,
  "stages": [
    {
      "id": "preflight",
      "status": "done",
      "startedAt": "2026-12-03T19:27:46+03:00",
      "finishedAt": "2026-12-03T19:27:48+03:00"
    },
    {
      "id": "manifest",
      "status": "done",
      "startedAt": "2026-12-03T19:27:48+03:00",
      "finishedAt": "2026-12-03T19:29:33+03:00"
    },
    {
      "id": "briefing",
      "status": "done",
      "startedAt": "2026-12-03T19:29:33+03:00",
      "finishedAt": "2026-12-03T19:29:33+03:00"
    },
    {
      "id": "spec",
      "status": "done",
      "startedAt": "2026-12-03T19:29:33+03:00",
      "finishedAt": "2026-12-03T19:30:13+03:00"
    },
    {
      "id": "plan",
      "status": "done",
      "startedAt": "2026-12-03T19:30:13+03:00",
      "finishedAt": "2026-12-03T19:30:16+03:00"
    },
    {
      "id": "build",
      "status": "active",
      "startedAt": "2026-12-03T19:30:16+03:00"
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
    "total": 16,
    "done": 2,
    "inTicket": 14,
    "inSpec": 0,
    "placeholder": 0,
    "deferred": 0,
    "dropped": 0
  },
  "tickets": [
    {
      "id": "01",
      "title": "Вход в CRM",
      "requirements": [
        "R01",
        "R02",
        "R03",
        "R09",
        "G01"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "sm-techno-web/components/crm"
      ],
      "review": "общее",
      "model": "Sol 6.2",
      "status": "done",
      "startedAt": "2026-12-03T19:30:17+03:00",
      "retries": 0,
      "repairs": 0,
      "finishedAt": "2026-12-03T19:38:34+03:00",
      "commit": "cfb155a"
    },
    {
      "id": "02",
      "title": "Доска и карточка",
      "requirements": [
        "R02",
        "R04",
        "R05",
        "R06",
        "R09"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "sm-techno-web/components/requests"
      ],
      "review": "общее",
      "model": "Sol 6.2",
      "status": "done",
      "startedAt": "2026-12-03T19:32:00+03:00",
      "retries": 0,
      "repairs": 0,
      "finishedAt": "2026-12-03T19:38:34+03:00",
      "commit": "3d24e9c"
    },
    {
      "id": "03",
      "title": "Переписка и файлы",
      "requirements": [
        "R05",
        "R06",
        "R07",
        "R08",
        "R09",
        "G07"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "sm-techno-web/components/supply/request-chat.tsx"
      ],
      "review": "общее",
      "model": "Sol 6.2",
      "status": "in-progress",
      "startedAt": "2026-12-03T19:32:01+03:00",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "04",
      "title": "Данные списка",
      "requirements": [
        "R03",
        "R04",
        "R07",
        "R09",
        "G06",
        "G07"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "stock_sync_web/request_supply.py"
      ],
      "review": "общее",
      "model": "Sol 6.2",
      "status": "in-progress",
      "retries": 0,
      "repairs": 0,
      "startedAt": "2026-12-03T19:38:35+03:00"
    },
    {
      "id": "05",
      "title": "Десктопный список, карточка и перенос заявок",
      "requirements": [
        "G01",
        "G02",
        "G03",
        "G04",
        "G05",
        "G06",
        "G07"
      ],
      "blockedBy": [
        "01",
        "02",
        "03"
      ],
      "wave": 2,
      "zone": [
        "sm-techno-web/components/requests",
        "sm-techno-web/components/supply/supply-workspace.tsx",
        "sm-techno-web/tests/e2e/desktop-requests.spec.ts"
      ],
      "review": "общее",
      "model": null,
      "status": "in-progress",
      "retries": 0,
      "repairs": 0,
      "startedAt": "2026-12-03T19:38:35+03:00"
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
    "found": 2,
    "fixed": 2,
    "deferred": 0,
    "items": [
      "Участники в карточке и метаданные вложений отражены явно"
    ]
  },
  "concerns": [],
  "blind": null,
  "beats": [
    "2026-12-03T19:27:46+03:00",
    "2026-12-03T19:27:48+03:00",
    "2026-12-03T19:29:32+03:00",
    "2026-12-03T19:29:33+03:00",
    "2026-12-03T19:30:13+03:00",
    "2026-12-03T19:30:14+03:00",
    "2026-12-03T19:30:16+03:00",
    "2026-12-03T19:30:17+03:00",
    "2026-12-03T19:31:59+03:00",
    "2026-12-03T19:32:00+03:00",
    "2026-12-03T19:32:01+03:00",
    "2026-12-03T19:33:17+03:00",
    "2026-12-03T19:35:22+03:00",
    "2026-12-03T19:35:23+03:00",
    "2026-12-03T19:38:32+03:00",
    "2026-12-03T19:38:33+03:00",
    "2026-12-03T19:38:34+03:00",
    "2026-12-03T19:38:35+03:00"
  ],
  "rev": 22,
  "waiting": null,
  "waits": [],
  "log": [
    {
      "t": "2026-12-03T19:27:46+03:00",
      "k": "init"
    },
    {
      "t": "2026-12-03T19:27:48+03:00",
      "k": "stage",
      "id": "manifest",
      "act": "start"
    },
    {
      "t": "2026-12-03T19:29:33+03:00",
      "k": "stage",
      "id": "briefing",
      "act": "start"
    },
    {
      "t": "2026-12-03T19:29:33+03:00",
      "k": "gate",
      "g": "G1",
      "ok": true,
      "open": 0,
      "total": 9
    },
    {
      "t": "2026-12-03T19:29:33+03:00",
      "k": "stage",
      "id": "spec",
      "act": "start"
    },
    {
      "t": "2026-12-03T19:30:13+03:00",
      "k": "stage",
      "id": "plan",
      "act": "start"
    },
    {
      "t": "2026-12-03T19:30:14+03:00",
      "k": "gate",
      "g": "G3",
      "ok": false,
      "problems": 4
    },
    {
      "t": "2026-12-03T19:30:16+03:00",
      "k": "stage",
      "id": "build",
      "act": "start"
    },
    {
      "t": "2026-12-03T19:30:17+03:00",
      "k": "ticket",
      "ids": [
        "01"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-03T19:31:59+03:00",
      "k": "gate",
      "g": "G2",
      "ok": true,
      "found": 0,
      "fixed": 0,
      "deferred": 0
    },
    {
      "t": "2026-12-03T19:31:59+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-03T19:32:00+03:00",
      "k": "ticket",
      "ids": [
        "02"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-03T19:32:01+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-03T19:33:17+03:00",
      "k": "gate",
      "g": "G2",
      "ok": true,
      "found": 2,
      "fixed": 2,
      "deferred": 0
    },
    {
      "t": "2026-12-03T19:35:22+03:00",
      "k": "tickets",
      "n": 5
    },
    {
      "t": "2026-12-03T19:35:23+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-03T19:38:32+03:00",
      "k": "tickets",
      "n": 5
    },
    {
      "t": "2026-12-03T19:38:33+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-03T19:38:34+03:00",
      "k": "ticket",
      "ids": [
        "01"
      ],
      "act": "done"
    },
    {
      "t": "2026-12-03T19:38:34+03:00",
      "k": "ticket",
      "ids": [
        "02"
      ],
      "act": "done"
    },
    {
      "t": "2026-12-03T19:38:35+03:00",
      "k": "ticket",
      "ids": [
        "04",
        "05"
      ],
      "act": "start"
    }
  ],
  "reqList": [
    {
      "id": "R01",
      "text": "№ 3 — стартовый мобильный экран CRM с тремя разрешёнными направлениями",
      "status": "done"
    },
    {
      "id": "R02",
      "text": "Раздельные компании, роли, единый интерфейс; работа без Telegram",
      "status": "done"
    },
    {
      "id": "R03",
      "text": "Вопрос, готовый ответ и срок в ближайших событиях; открыть чат к непрочитанному",
      "status": "in-ticket"
    },
    {
      "id": "R04",
      "text": "№ 5 — мобильная доска по одному настраиваемому этапу, сроки и непрочитанные",
      "status": "in-ticket"
    },
    {
      "id": "R05",
      "text": "Карточка, чат, файлы заявки, видны номер, тема и клиент",
      "status": "in-ticket"
    },
    {
      "id": "R06",
      "text": "Данные, контакты, этап, снабжение, срок, описание передачи, участники, возврат и компактная шапка",
      "status": "in-ticket"
    },
    {
      "id": "R07",
      "text": "Переписка, отправка вложений и итогового ответа, непрочитанные",
      "status": "in-ticket"
    },
    {
      "id": "R08",
      "text": "Общий список вложений, метаданные и скачивание на телефон",
      "status": "in-ticket"
    },
    {
      "id": "R09",
      "text": "Сохранить действующие операции и ограничения, мобильный экран на обеих компаниях",
      "status": "in-ticket"
    },
    {
      "id": "G01",
      "text": "Первый вариант десктопа: верхние вкладки CRM",
      "status": "in-ticket"
    },
    {
      "id": "G02",
      "text": "Четвёртый вариант: лента и выбранная заявка рядом",
      "status": "in-ticket"
    },
    {
      "id": "G03",
      "text": "Карточка внутри заявки по выбранному образцу",
      "status": "in-ticket"
    },
    {
      "id": "G04",
      "text": "Все поля доступны и на телефоне с оптимизированной компоновкой",
      "status": "in-ticket"
    },
    {
      "id": "G05",
      "text": "Drag and drop для заявок на десктопе",
      "status": "in-ticket"
    },
    {
      "id": "G06",
      "text": "Создать заявку без телефона, выбранного клиента достаточно",
      "status": "in-ticket"
    },
    {
      "id": "G07",
      "text": "Передать в снабжение без файла",
      "status": "in-ticket"
    }
  ],
  "gates": {
    "G1": {
      "ok": true,
      "at": "2026-12-03T19:29:33+03:00",
      "open": 0,
      "total": 9
    },
    "G3": {
      "ok": true,
      "at": "2026-12-03T19:38:33+03:00",
      "problems": 0
    },
    "G2": {
      "ok": true,
      "at": "2026-12-03T19:33:17+03:00",
      "found": 2,
      "fixed": 2,
      "deferred": 0
    }
  },
  "result": null
}
