window.STATE =
{
  "version": 2,
  "slug": "mobile-crm",
  "dir": "2026-12-03-mobile-crm",
  "title": "Мобильная CRM — обзор, этапы и заявка",
  "mode": "semi",
  "depth": "normal",
  "tier": null,
  "briefFile": "2026-12-03-brief.md",
  "memoryFile": "AGENTS.md",
  "memoryOwner": "user",
  "skillDir": "C:/Users/Alexandr/.codex/skills/autopilot",
  "baseCommit": "cef1e009d69c241251cb25216a586f3453fc095a",
  "startedAt": "2026-12-03T19:27:46+03:00",
  "updatedAt": "2026-12-03T20:35:37+03:00",
  "finishedAt": "2026-12-03T20:35:37+03:00",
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
      "status": "done",
      "startedAt": "2026-12-03T19:30:16+03:00",
      "finishedAt": "2026-12-03T20:20:57+03:00"
    },
    {
      "id": "review",
      "status": "done",
      "startedAt": "2026-12-03T20:20:57+03:00",
      "finishedAt": "2026-12-03T20:32:24+03:00"
    },
    {
      "id": "final",
      "status": "done",
      "startedAt": "2026-12-03T20:32:24+03:00",
      "finishedAt": "2026-12-03T20:35:37+03:00"
    }
  ],
  "requirements": {
    "total": 18,
    "done": 18,
    "inTicket": 0,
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
      "finishedAt": "2026-12-03T19:38:34+03:00",
      "retries": 0,
      "repairs": 0,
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
      "finishedAt": "2026-12-03T19:38:34+03:00",
      "retries": 0,
      "repairs": 0,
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
      "status": "done",
      "startedAt": "2026-12-03T19:45:24+03:00",
      "finishedAt": "2026-12-03T20:02:09+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 4,
        "failed": 0
      },
      "commit": "e09d9b3"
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
      "status": "done",
      "startedAt": "2026-12-03T19:45:24+03:00",
      "finishedAt": "2026-12-03T19:49:04+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 4,
        "failed": 0
      },
      "commit": "c28d9a1"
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
      "status": "done",
      "startedAt": "2026-12-03T19:49:21+03:00",
      "finishedAt": "2026-12-03T20:00:21+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 5,
        "failed": 0
      },
      "commit": "89af8bf"
    },
    {
      "id": "06",
      "title": "Прозрачные стили CRM",
      "requirements": [
        "G08"
      ],
      "blockedBy": [
        "01",
        "02",
        "03",
        "05"
      ],
      "wave": 3,
      "zone": [
        "sm-techno-web/components/requests",
        "sm-techno-web/components/crm",
        "sm-techno-web/components/supply",
        "sm-techno-web/app"
      ],
      "review": "общее",
      "model": null,
      "status": "done",
      "startedAt": "2026-12-03T20:00:43+03:00",
      "finishedAt": "2026-12-03T20:10:40+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 2,
        "failed": 0
      },
      "commit": "6c99191"
    },
    {
      "id": "07",
      "title": "Общая доска заявок",
      "requirements": [
        "G09"
      ],
      "blockedBy": [
        "05",
        "06"
      ],
      "wave": 4,
      "zone": [
        "sm-techno-web/components/requests",
        "sm-techno-web/tests/e2e/desktop-requests.spec.ts"
      ],
      "review": "общее",
      "model": null,
      "status": "done",
      "startedAt": "2026-12-03T20:10:40+03:00",
      "finishedAt": "2026-12-03T20:20:56+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 2,
        "failed": 0
      },
      "commit": "41bbac0"
    },
    {
      "id": "F1",
      "title": "Поправки после код-ревью",
      "requirements": [
        "R05",
        "R06",
        "R07",
        "R08",
        "R09",
        "G06"
      ],
      "blockedBy": [
        "03",
        "04",
        "05",
        "07"
      ],
      "wave": 5,
      "zone": [
        "stock_sync_web/request_board.py",
        "sm-techno-web/components/requests",
        "sm-techno-web/components/supply"
      ],
      "review": "общее",
      "model": null,
      "status": "done",
      "retries": 0,
      "repairs": 0,
      "startedAt": "2026-12-03T20:23:48+03:00",
      "finishedAt": "2026-12-03T20:32:24+03:00",
      "tests": {
        "passed": 14,
        "failed": 0
      },
      "commit": "1566061"
    }
  ],
  "tests": {
    "passed": 415,
    "failed": 0
  },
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
  "blind": {
    "checked": 8,
    "matched": 8,
    "mismatches": []
  },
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
    "2026-12-03T19:38:35+03:00",
    "2026-12-03T19:40:24+03:00",
    "2026-12-03T19:45:23+03:00",
    "2026-12-03T19:45:24+03:00",
    "2026-12-03T19:49:04+03:00",
    "2026-12-03T19:49:21+03:00",
    "2026-12-03T19:50:27+03:00",
    "2026-12-03T20:00:21+03:00",
    "2026-12-03T20:00:41+03:00",
    "2026-12-03T20:00:42+03:00",
    "2026-12-03T20:00:43+03:00",
    "2026-12-03T20:02:09+03:00",
    "2026-12-03T20:09:31+03:00",
    "2026-12-03T20:09:32+03:00",
    "2026-12-03T20:10:40+03:00",
    "2026-12-03T20:20:56+03:00",
    "2026-12-03T20:20:57+03:00",
    "2026-12-03T20:23:47+03:00",
    "2026-12-03T20:23:48+03:00",
    "2026-12-03T20:32:24+03:00",
    "2026-12-03T20:35:36+03:00",
    "2026-12-03T20:35:37+03:00"
  ],
  "rev": 50,
  "waiting": null,
  "waits": [
    {
      "kind": "stop",
      "from": "2026-12-03T19:40:24+03:00",
      "to": "2026-12-03T19:45:23+03:00"
    }
  ],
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
    },
    {
      "t": "2026-12-03T19:40:24+03:00",
      "k": "ask",
      "kind": "stop",
      "note": "Остановлено владельцем для передачи в новый чат. Состояние сохранено в handoff."
    },
    {
      "t": "2026-12-03T19:45:23+03:00",
      "k": "answered",
      "kind": "stop"
    },
    {
      "t": "2026-12-03T19:45:23+03:00",
      "k": "ticket",
      "ids": [
        "03",
        "04",
        "05"
      ],
      "act": "reset"
    },
    {
      "t": "2026-12-03T19:45:24+03:00",
      "k": "ticket",
      "ids": [
        "03",
        "04"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-03T19:49:04+03:00",
      "k": "ticket",
      "ids": [
        "04"
      ],
      "act": "done",
      "tests": {
        "passed": 4,
        "failed": 0
      }
    },
    {
      "t": "2026-12-03T19:49:21+03:00",
      "k": "ticket",
      "ids": [
        "05"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-03T20:00:21+03:00",
      "k": "ticket",
      "ids": [
        "05"
      ],
      "act": "done",
      "tests": {
        "passed": 5,
        "failed": 0
      }
    },
    {
      "t": "2026-12-03T20:00:41+03:00",
      "k": "tickets",
      "n": 6
    },
    {
      "t": "2026-12-03T20:00:42+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-03T20:00:43+03:00",
      "k": "ticket",
      "ids": [
        "06"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-03T20:02:09+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "done",
      "tests": {
        "passed": 4,
        "failed": 0
      }
    },
    {
      "t": "2026-12-03T20:09:31+03:00",
      "k": "tickets",
      "n": 7
    },
    {
      "t": "2026-12-03T20:09:32+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-03T20:10:40+03:00",
      "k": "ticket",
      "ids": [
        "06"
      ],
      "act": "done",
      "tests": {
        "passed": 2,
        "failed": 0
      }
    },
    {
      "t": "2026-12-03T20:10:40+03:00",
      "k": "ticket",
      "ids": [
        "07"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-03T20:20:56+03:00",
      "k": "ticket",
      "ids": [
        "07"
      ],
      "act": "done",
      "tests": {
        "passed": 2,
        "failed": 0
      }
    },
    {
      "t": "2026-12-03T20:20:57+03:00",
      "k": "stage",
      "id": "review",
      "act": "start"
    },
    {
      "t": "2026-12-03T20:23:47+03:00",
      "k": "tickets",
      "n": 8
    },
    {
      "t": "2026-12-03T20:23:48+03:00",
      "k": "ticket",
      "ids": [
        "F1"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-03T20:32:24+03:00",
      "k": "ticket",
      "ids": [
        "F1"
      ],
      "act": "done",
      "tests": {
        "passed": 14,
        "failed": 0
      }
    },
    {
      "t": "2026-12-03T20:32:24+03:00",
      "k": "stage",
      "id": "final",
      "act": "start"
    },
    {
      "t": "2026-12-03T20:35:36+03:00",
      "k": "gate",
      "g": "G4",
      "ok": true,
      "checked": 8,
      "matched": 8
    },
    {
      "t": "2026-12-03T20:35:36+03:00",
      "k": "tests",
      "passed": 415,
      "failed": 0
    },
    {
      "t": "2026-12-03T20:35:37+03:00",
      "k": "finish",
      "result": "Стеклянная доска по этапам, карточка и чат рядом на десктопе, мобильные обзор и вкладки заявки"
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
      "status": "done"
    },
    {
      "id": "R04",
      "text": "№ 5 — мобильная доска по одному настраиваемому этапу, сроки и непрочитанные",
      "status": "done"
    },
    {
      "id": "R05",
      "text": "Карточка, чат, файлы заявки, видны номер, тема и клиент",
      "status": "done"
    },
    {
      "id": "R06",
      "text": "Данные, контакты, этап, снабжение, срок, описание передачи, участники, возврат и компактная шапка",
      "status": "done"
    },
    {
      "id": "R07",
      "text": "Переписка, отправка вложений и итогового ответа, непрочитанные",
      "status": "done"
    },
    {
      "id": "R08",
      "text": "Общий список вложений, метаданные и скачивание на телефон",
      "status": "done"
    },
    {
      "id": "R09",
      "text": "Сохранить действующие операции и ограничения, мобильный экран на обеих компаниях",
      "status": "done"
    },
    {
      "id": "G01",
      "text": "Первый вариант десктопа: верхние вкладки CRM",
      "status": "done"
    },
    {
      "id": "G02",
      "text": "Четвёртый вариант: лента и выбранная заявка рядом",
      "status": "done"
    },
    {
      "id": "G03",
      "text": "Карточка внутри заявки по выбранному образцу",
      "status": "done"
    },
    {
      "id": "G04",
      "text": "Все поля доступны и на телефоне с оптимизированной компоновкой",
      "status": "done"
    },
    {
      "id": "G05",
      "text": "Drag and drop для заявок на десктопе",
      "status": "done"
    },
    {
      "id": "G06",
      "text": "Создать заявку без телефона, выбранного клиента достаточно",
      "status": "done"
    },
    {
      "id": "G07",
      "text": "Передать в снабжение без файла",
      "status": "done"
    },
    {
      "id": "G08",
      "text": "Все элементы новых экранов CRM используют прозрачность и стили приложения",
      "status": "done"
    },
    {
      "id": "G09",
      "text": "Общий вид заявок по образцу с колонками этапов и карточками",
      "status": "done"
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
      "at": "2026-12-03T20:09:32+03:00",
      "problems": 0
    },
    "G2": {
      "ok": true,
      "at": "2026-12-03T19:33:17+03:00",
      "found": 2,
      "fixed": 2,
      "deferred": 0
    },
    "G4": {
      "ok": true,
      "at": "2026-12-03T20:35:36+03:00",
      "checked": 8,
      "matched": 8
    }
  },
  "result": "Стеклянная доска по этапам, карточка и чат рядом на десктопе, мобильные обзор и вкладки заявки"
}
