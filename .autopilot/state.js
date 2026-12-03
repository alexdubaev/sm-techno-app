window.STATE =
{
  "version": 2,
  "slug": "requests-supply",
  "dir": "2026-12-03-requests-supply--wip",
  "title": "Заявки и снабжение",
  "mode": "semi",
  "depth": "normal",
  "tier": "T2",
  "briefFile": "2026-12-03-brief.md",
  "memoryFile": "AGENTS.md",
  "memoryOwner": "user",
  "skillDir": "C:/Users/Alexandr/.codex/skills/autopilot",
  "baseCommit": null,
  "startedAt": "2026-12-03T14:54:16+03:00",
  "updatedAt": "2026-12-03T14:59:24+03:00",
  "finishedAt": null,
  "stages": [
    {
      "id": "preflight",
      "status": "done",
      "startedAt": "2026-12-03T14:54:16+03:00",
      "finishedAt": "2026-12-03T14:54:38+03:00"
    },
    {
      "id": "manifest",
      "status": "done",
      "startedAt": "2026-12-03T14:54:38+03:00",
      "finishedAt": "2026-12-03T14:55:58+03:00"
    },
    {
      "id": "briefing",
      "status": "done",
      "startedAt": "2026-12-03T14:55:58+03:00",
      "finishedAt": "2026-12-03T14:56:18+03:00"
    },
    {
      "id": "spec",
      "status": "done",
      "startedAt": "2026-12-03T14:56:18+03:00",
      "finishedAt": "2026-12-03T14:58:31+03:00"
    },
    {
      "id": "plan",
      "status": "active",
      "startedAt": "2026-12-03T14:58:31+03:00"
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
    "total": 35,
    "done": 0,
    "inTicket": 35,
    "inSpec": 0,
    "placeholder": 0,
    "deferred": 0,
    "dropped": 0
  },
  "tickets": [
    {
      "id": "01",
      "title": "Роли и доступ",
      "requirements": [
        "R03",
        "R04",
        "R10",
        "R13",
        "R14",
        "R18",
        "R26",
        "R35"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "stock_sync_web/company_context.py",
        "sm-techno-web/components/settings/users/"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "02",
      "title": "Доска клиентских заявок",
      "requirements": [
        "R01",
        "R02",
        "R05",
        "R06",
        "R07",
        "R08",
        "R09",
        "R10",
        "R11",
        "R12",
        "R13",
        "R14",
        "R25"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "stock_sync_web/request_board.py",
        "sm-techno-web/components/requests/"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "03",
      "title": "Снабжение, файлы и чат",
      "requirements": [
        "R16",
        "R17",
        "R18",
        "R19",
        "R20",
        "R21",
        "R22",
        "R23",
        "R24",
        "R25",
        "R26",
        "R27",
        "R28",
        "R29",
        "R30",
        "R31",
        "R33"
      ],
      "blockedBy": [
        "02"
      ],
      "wave": 3,
      "zone": [
        "stock_sync_web/request_supply.py",
        "sm-techno-web/components/supply/"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "04",
      "title": "Создание сделки из заявки",
      "requirements": [
        "R06",
        "R15"
      ],
      "blockedBy": [
        "02"
      ],
      "wave": 3,
      "zone": [
        "stock_sync_web/crm_pipeline.py",
        "sm-techno-web/components/requests/request-deal.tsx"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "05",
      "title": "Добровольные оповещения",
      "requirements": [
        "R31",
        "R32",
        "R33",
        "R34"
      ],
      "blockedBy": [
        "03"
      ],
      "wave": 4,
      "zone": [
        "stock_sync_web/request_notifications.py",
        "sm-techno-web/components/settings/telegram/"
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
    "found": 4,
    "fixed": 4,
    "deferred": 0,
    "items": []
  },
  "concerns": [],
  "blind": null,
  "beats": [
    "2026-12-03T14:54:16+03:00",
    "2026-12-03T14:54:38+03:00",
    "2026-12-03T14:55:57+03:00",
    "2026-12-03T14:55:58+03:00",
    "2026-12-03T14:56:18+03:00",
    "2026-12-03T14:56:19+03:00",
    "2026-12-03T14:58:29+03:00",
    "2026-12-03T14:58:31+03:00",
    "2026-12-03T14:58:57+03:00",
    "2026-12-03T14:58:59+03:00",
    "2026-12-03T14:59:01+03:00",
    "2026-12-03T14:59:23+03:00",
    "2026-12-03T14:59:24+03:00"
  ],
  "rev": 14,
  "waiting": null,
  "waits": [],
  "log": [
    {
      "t": "2026-12-03T14:54:16+03:00",
      "k": "init"
    },
    {
      "t": "2026-12-03T14:54:38+03:00",
      "k": "stage",
      "id": "manifest",
      "act": "start"
    },
    {
      "t": "2026-12-03T14:55:58+03:00",
      "k": "stage",
      "id": "briefing",
      "act": "start"
    },
    {
      "t": "2026-12-03T14:56:18+03:00",
      "k": "gate",
      "g": "G1",
      "ok": false,
      "open": 35,
      "total": 35
    },
    {
      "t": "2026-12-03T14:56:18+03:00",
      "k": "stage",
      "id": "spec",
      "act": "start"
    },
    {
      "t": "2026-12-03T14:56:19+03:00",
      "k": "tier",
      "v": "T3"
    },
    {
      "t": "2026-12-03T14:58:29+03:00",
      "k": "gate",
      "g": "G2",
      "ok": true,
      "found": 4,
      "fixed": 4,
      "deferred": 0
    },
    {
      "t": "2026-12-03T14:58:31+03:00",
      "k": "stage",
      "id": "plan",
      "act": "start"
    },
    {
      "t": "2026-12-03T14:58:57+03:00",
      "k": "tier",
      "v": "T2"
    },
    {
      "t": "2026-12-03T14:58:59+03:00",
      "k": "tickets",
      "n": 5
    },
    {
      "t": "2026-12-03T14:59:01+03:00",
      "k": "gate",
      "g": "G3",
      "ok": false,
      "problems": 5
    },
    {
      "t": "2026-12-03T14:59:23+03:00",
      "k": "tickets",
      "n": 5
    },
    {
      "t": "2026-12-03T14:59:24+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    }
  ],
  "reqList": [
    {
      "id": "R01",
      "text": "общие доски, типа как в yougile с событиями",
      "status": "in-ticket"
    },
    {
      "id": "R02",
      "text": "пока только заявки от клиента",
      "status": "in-ticket"
    },
    {
      "id": "R03",
      "text": "Он должен быть единым",
      "status": "in-ticket"
    },
    {
      "id": "R04",
      "text": "разные менеджеры, разные базы данных, разные клиенты",
      "status": "in-ticket"
    },
    {
      "id": "R05",
      "text": "можно записать просто по имени и номеру телефона",
      "status": "in-ticket"
    },
    {
      "id": "R06",
      "text": "Полную карточку можно будет оформить позже",
      "status": "in-ticket"
    },
    {
      "id": "R07",
      "text": "по одной общей доске на каждую компанию",
      "status": "in-ticket"
    },
    {
      "id": "R08",
      "text": "сам добавлять и называть столбцы",
      "status": "in-ticket"
    },
    {
      "id": "R09",
      "text": "создавать новые заявки, перемещать их куда надо",
      "status": "in-ticket"
    },
    {
      "id": "R10",
      "text": "менеджер работает только внутри своего, то, что он создал",
      "status": "in-ticket"
    },
    {
      "id": "R11",
      "text": "только администратор",
      "status": "in-ticket"
    },
    {
      "id": "R12",
      "text": "архив. Он должен будет ее помещать с каким-то определенным комментарием",
      "status": "in-ticket"
    },
    {
      "id": "R13",
      "text": "Наблюдатель, как и везде, он просто может все это просматривать",
      "status": "in-ticket"
    },
    {
      "id": "R14",
      "text": "чтобы если что я мог отключить эту функцию",
      "status": "in-ticket"
    },
    {
      "id": "R15",
      "text": "нажимается создать сделку",
      "status": "in-ticket"
    },
    {
      "id": "R16",
      "text": "отправить в снабжение",
      "status": "in-ticket"
    },
    {
      "id": "R17",
      "text": "свой отдельный экран, его не должны видеть менеджеры",
      "status": "in-ticket"
    },
    {
      "id": "R18",
      "text": "права доступа снабженца",
      "status": "in-ticket"
    },
    {
      "id": "R19",
      "text": "в разделе, там, отвечено от снабжения",
      "status": "in-ticket"
    },
    {
      "id": "R20",
      "text": "должна быть с помощью вложений",
      "status": "in-ticket"
    },
    {
      "id": "R21",
      "text": "возможность у менеджера тоже написать просто отдельно",
      "status": "in-ticket"
    },
    {
      "id": "R22",
      "text": "ответить до такого-то времени",
      "status": "in-ticket"
    },
    {
      "id": "R23",
      "text": "подгрузил дальше файл в эту заявку",
      "status": "in-ticket"
    },
    {
      "id": "R24",
      "text": "скачать себе на компьютер или даже скачать его себе на телефон",
      "status": "in-ticket"
    },
    {
      "id": "R25",
      "text": "удобно работать и на телефоне",
      "status": "in-ticket"
    },
    {
      "id": "R26",
      "text": "смотреть их переписку со снабжением",
      "status": "in-ticket"
    },
    {
      "id": "R27",
      "text": "какой-нибудь посмотрим на GitHub",
      "status": "in-ticket"
    },
    {
      "id": "R28",
      "text": "внутренний такой небольшой чатик между снабженцем и менеджером, который создал именно эту заявку",
      "status": "in-ticket"
    },
    {
      "id": "R29",
      "text": "фотку шильдика",
      "status": "in-ticket"
    },
    {
      "id": "R30",
      "text": "Чат прямо в заявке, непрочитанные показываем на доске",
      "status": "in-ticket"
    },
    {
      "id": "R31",
      "text": "пока уведомляй всех",
      "status": "in-ticket"
    },
    {
      "id": "R32",
      "text": "уведомление со ссылкой, если снабженец задал вопрос или уже отправил готовый ответ",
      "status": "in-ticket"
    },
    {
      "id": "R33",
      "text": "подключать по желанию",
      "status": "in-ticket"
    },
    {
      "id": "R34",
      "text": "сделаем пока телеграм для проверки",
      "status": "in-ticket"
    },
    {
      "id": "R35",
      "text": "сабагентов sol 6.2",
      "status": "in-ticket"
    }
  ],
  "gates": {
    "G1": {
      "ok": false,
      "at": "2026-12-03T14:56:18+03:00",
      "open": 35,
      "total": 35
    },
    "G2": {
      "ok": true,
      "at": "2026-12-03T14:58:29+03:00",
      "found": 4,
      "fixed": 4,
      "deferred": 0
    },
    "G3": {
      "ok": true,
      "at": "2026-12-03T14:59:24+03:00",
      "problems": 0
    }
  },
  "result": null
}
