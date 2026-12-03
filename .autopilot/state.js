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
  "updatedAt": "2026-12-03T19:30:14+03:00",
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
      "status": "active",
      "startedAt": "2026-12-03T19:30:13+03:00"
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
    "total": 9,
    "done": 0,
    "inTicket": 9,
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
        "R09"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [],
      "review": "общее",
      "model": "Sol 6.2",
      "status": "pending",
      "retries": 0,
      "repairs": 0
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
      "zone": [],
      "review": "общее",
      "model": "Sol 6.2",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "03",
      "title": "Переписка и файлы",
      "requirements": [
        "R05",
        "R06",
        "R07",
        "R08",
        "R09"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [],
      "review": "общее",
      "model": "Sol 6.2",
      "status": "pending",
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
        "R09"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [],
      "review": "общее",
      "model": "Sol 6.2",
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
  "coverage": null,
  "concerns": [],
  "blind": null,
  "beats": [
    "2026-12-03T19:27:46+03:00",
    "2026-12-03T19:27:48+03:00",
    "2026-12-03T19:29:32+03:00",
    "2026-12-03T19:29:33+03:00",
    "2026-12-03T19:30:13+03:00",
    "2026-12-03T19:30:14+03:00"
  ],
  "rev": 8,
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
    }
  ],
  "reqList": [
    {
      "id": "R01",
      "text": "№ 3 — стартовый мобильный экран CRM с тремя разрешёнными направлениями",
      "status": "in-ticket"
    },
    {
      "id": "R02",
      "text": "Раздельные компании, роли, единый интерфейс; работа без Telegram",
      "status": "in-ticket"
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
      "ok": false,
      "at": "2026-12-03T19:30:14+03:00",
      "problems": 4
    }
  },
  "result": null
}
