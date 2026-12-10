window.STATE =
{
  "version": 2,
  "slug": "crm-analysis-improvements",
  "dir": "2026-12-10-crm-analysis-improvements--wip",
  "title": "Аудит последних изменений CRM и улучшения",
  "mode": "semi",
  "depth": "normal",
  "tier": "T2",
  "briefFile": "2026-12-10-brief.md",
  "memoryFile": "AGENTS.md",
  "memoryOwner": "user",
  "skillDir": "C:/Users/Alexandr/.claude/skills/autopilot",
  "baseCommit": null,
  "startedAt": "2026-12-10T13:59:05+03:00",
  "updatedAt": "2026-12-10T21:57:36+03:00",
  "finishedAt": null,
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
      "status": "active",
      "startedAt": "2026-12-10T21:55:22+03:00"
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
    "total": 55,
    "done": 0,
    "inTicket": 55,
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
      "status": "pending",
      "retries": 0,
      "repairs": 0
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
      "status": "pending",
      "retries": 0,
      "repairs": 0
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
      "status": "pending",
      "retries": 0,
      "repairs": 0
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
  "concerns": [],
  "blind": null,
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
    "2026-12-10T21:57:36+03:00"
  ],
  "rev": 22,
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
    }
  ],
  "reqList": [
    {
      "id": "R01",
      "text": "«почта иногда долго грузится. Может быть, можно как-то её ускорить, оптимизировать этот процесс»",
      "status": "in-ticket"
    },
    {
      "id": "R02",
      "text": "«чтобы всё было в интерфейсе хорошо, нигде друг на дружку ничего не находило»",
      "status": "in-ticket"
    },
    {
      "id": "R03",
      "text": "«не изменяя глобальный интерфейс, можно переставлять какие-то кнопки, ещё что-то, логику»",
      "status": "in-ticket"
    },
    {
      "id": "R04",
      "text": "«как с этим будет очень удобно работать менеджеру»",
      "status": "in-ticket"
    },
    {
      "id": "R05",
      "text": "«как с этим будет очень работать и мне, как администратору и владельцу»",
      "status": "in-ticket"
    },
    {
      "id": "R06",
      "text": "«добавляли информацию о клиентах, чтобы можно было удобно звонить»",
      "status": "in-ticket"
    },
    {
      "id": "R10",
      "text": "«Статика Roundcube не кэшируется … Кэш для static.php, страницы остаются no-store»",
      "status": "in-ticket"
    },
    {
      "id": "R11",
      "text": "«Нет imap_cache/messages_cache … каждый AJAX-запрос — новый TLS+LOGIN» + Q1 «q1 да»",
      "status": "in-ticket"
    },
    {
      "id": "R12",
      "text": "«/launch ждёт /account — запускать параллельно»",
      "status": "in-ticket"
    },
    {
      "id": "R13",
      "text": "«Бейдж /unread … общий кэш на backend, на странице почты не опрашивать»",
      "status": "in-ticket"
    },
    {
      "id": "R14",
      "text": "«Почтовый допуск живёт фиксированные 30 мин без продления … Скользящее продление»",
      "status": "in-ticket"
    },
    {
      "id": "R15",
      "text": "«Держать iframe почты живым при переходах по CRM»",
      "status": "in-ticket"
    },
    {
      "id": "R20",
      "text": "«После звонка из списка форма итога не открывается, автооткрытие только из карточки и только на телефоне»",
      "status": "in-ticket"
    },
    {
      "id": "R21",
      "text": "«SIRNICE: один номер всё равно открывает диалог выбора»",
      "status": "in-ticket"
    },
    {
      "id": "R22",
      "text": "«Итог с перезвоном создаёт новое напоминание и не закрывает старое … дубли и ложные «просрочено»»",
      "status": "in-ticket"
    },
    {
      "id": "R23",
      "text": "«Чипы исхода и пресеты в форме итога»",
      "status": "in-ticket"
    },
    {
      "id": "R24",
      "text": "«Сохранить и следующий»",
      "status": "in-ticket"
    },
    {
      "id": "R25",
      "text": "«поиск по цифрам телефона в любом формате»",
      "status": "in-ticket"
    },
    {
      "id": "R26",
      "text": "«черновик итога не теряется при закрытии»",
      "status": "in-ticket"
    },
    {
      "id": "R27",
      "text": "«Мобильная карточка: шапка занимает ~430 из 844 px, нет последнего звонка и ближайшего перезвона»",
      "status": "in-ticket"
    },
    {
      "id": "R30",
      "text": "«После «Отметить отправку» и «Выполнено» нет перехода к перезвону или согласию; «Клиент согласился» только в карточке КП»",
      "status": "in-ticket"
    },
    {
      "id": "R31",
      "text": "«Из очереди в КП нет возврата «К очереди»; «Вернуться к заявке» теряет from»",
      "status": "in-ticket"
    },
    {
      "id": "R32",
      "text": "«Кнопка «Только просроченные и без шага» считает застрявшими свежие ответы и неотправленные КП»",
      "status": "in-ticket"
    },
    {
      "id": "R33",
      "text": "«Блок КП в заявке знает только «Черновик/Отправлено», после создания КП главная кнопка — «Создать сделку»»",
      "status": "in-ticket"
    },
    {
      "id": "R34",
      "text": "«Числа очереди по группам спрятаны за «Фильтры»»",
      "status": "in-ticket"
    },
    {
      "id": "R35",
      "text": "«Известные баги к починке: стадия КП в заявке и счётчики журнала»",
      "status": "in-ticket"
    },
    {
      "id": "R36",
      "text": "«Известные баги к починке: … N+1 и подпись only_stuck»",
      "status": "in-ticket"
    },
    {
      "id": "R37",
      "text": "«Известные баги к починке: … «у меня» у чужой заявки»",
      "status": "in-ticket"
    },
    {
      "id": "R38",
      "text": "«Известные баги к починке: … дубль «Создать сделку» на телефоне»",
      "status": "in-ticket"
    },
    {
      "id": "R39",
      "text": "«Запись про setFilters похоже устарела — проверить тестом»",
      "status": "in-ticket"
    },
    {
      "id": "R40",
      "text": "«В карточке клиента нет ответственного и переназначения»",
      "status": "in-ticket"
    },
    {
      "id": "R41",
      "text": "«в истории звонка нет автора, хотя authorUserId приходит»",
      "status": "in-ticket"
    },
    {
      "id": "R42",
      "text": "«Сводка «менеджер × просрочки»» + «Да, обе»",
      "status": "in-ticket"
    },
    {
      "id": "R43",
      "text": "«Согласованное КП можно закрыть только причиной потери» + Q2 «Да, с миграцией»",
      "status": "in-ticket"
    },
    {
      "id": "R44",
      "text": "«метрика «Согласовано» в воронке» (Q2)",
      "status": "in-ticket"
    },
    {
      "id": "R45",
      "text": "«колонка «последний контакт» в списке клиентов» + «Да, обе»",
      "status": "in-ticket"
    },
    {
      "id": "R50",
      "text": "«новая вкладка и PWA всегда открывают СМ ТЕХНО. Запасной вариант — последняя компания в localStorage»",
      "status": "in-ticket"
    },
    {
      "id": "R51",
      "text": "«Название компании не видно на телефоне после прокрутки и в заголовке вкладки»",
      "status": "in-ticket"
    },
    {
      "id": "R52",
      "text": "«Напоминания всплывают заново на каждом переходе … и не называют компанию»",
      "status": "in-ticket"
    },
    {
      "id": "R53",
      "text": "«Переключателя компании нет в CRM и в «Ещё» на телефоне» + Q3 «Да, добавить»",
      "status": "in-ticket"
    },
    {
      "id": "R54",
      "text": "«Меню SIRNICE показывает разделы 1С, которых в компании нет»",
      "status": "in-ticket"
    },
    {
      "id": "R60",
      "text": "«Счётчики разделов перезапускаются на каждом переходе … и качают полные списки заявок и снабжения ради одной цифры»",
      "status": "in-ticket"
    },
    {
      "id": "R61",
      "text": "«Очередь каждые 30 с читает все КП компании за всё время и все выполненные перезвоны с историей»",
      "status": "in-ticket"
    },
    {
      "id": "R62",
      "text": "«N+1 в GET /api/crm/clients у СМ ТЕХНО: 4–5 запросов на клиента»",
      "status": "in-ticket"
    },
    {
      "id": "R63",
      "text": "«auth/me и companies грузятся последовательно, экран ждёт оба»",
      "status": "in-ticket"
    },
    {
      "id": "R64",
      "text": "«Напоминания (60 с) и очередь (30 с) опрашивают и в скрытой вкладке»",
      "status": "in-ticket"
    },
    {
      "id": "R65",
      "text": "«прокси не передаёт отмену и тайм-аут»",
      "status": "in-ticket"
    },
    {
      "id": "R66",
      "text": "«Клиентский кэш GET у SIRNICE выключен намеренно … Включать только с точечной инвалидацией»",
      "status": "in-ticket"
    },
    {
      "id": "R70",
      "text": "«Шторки на 390: шапка полупрозрачная, заголовок наезжает на текст»",
      "status": "in-ticket"
    },
    {
      "id": "R71",
      "text": "«Список клиентов СМ ТЕХНО на 768: фильтры без переноса, «Почта» вылезает за экран»",
      "status": "in-ticket"
    },
    {
      "id": "R72",
      "text": "«Журнал КП на 1280/1600: … статус «Чернов…», «Создано» и «Действия» за экраном»",
      "status": "in-ticket"
    },
    {
      "id": "R73",
      "text": "«Тост напоминания 5 с закрывает нижнее меню и кнопку «Новая заявка» на 390»",
      "status": "in-ticket"
    },
    {
      "id": "R74",
      "text": "«/dashboard на 390: список менеджеров во вложенной прокрутке»",
      "status": "in-ticket"
    },
    {
      "id": "R75",
      "text": "«Тап-цели меньше 40 px: полоса разделов 34 px, кнопки нового КП 28 px»",
      "status": "in-ticket"
    },
    {
      "id": "R80",
      "text": "«Вкладка «Документы» в карточке SIRNICE на стенде показала то же имя клиента, что у СМ ТЕХНО … Проверить первым»",
      "status": "in-ticket"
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
      "at": "2026-12-10T21:57:17+03:00",
      "problems": 0
    }
  },
  "result": null
}
