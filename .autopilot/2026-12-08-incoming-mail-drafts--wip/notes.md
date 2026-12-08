# Срез исходного кода

База `e78eb88`, отдельный worktree `codex/crm-incoming-mail-drafts`. Ветка старого пилота `D:/codex/sm-techno-mail-pilot` относится к отдельной сборке веб-почты.

- `stock_sync_web/mail_accounts.py`: `MailAccount` и `get_owned_account` с ключом `(company_id, owner_user_id)`. `account_password` расшифровывает в памяти, `PROVIDERS` задаёт доверенные хосты. В `mail_api.py` `owned_account` берёт контекст компании; `create_mail_router` использует уникальность аккаунта и привязку к владельцу. ID меняется при переподключении, revision — при смене пароля.
- `company_context.py`: `CompanyRegistry.resolve` проверяет членство и строит `CompanyContext`. Контекст содержит сервис и БД активной компании. Фоновый вызов строит контекст заново, без web-сессии.
- `request_board.py`: `RequestBoard.require_creator_role`, `require_client`, `search_clients`, `create_request_board_router`. Создание допускает admin/user в контексте заявок. Существующий маршрут создания принимает идемпотентный operation_key.
- `request_supply.py`: `RequestSupply._thread_access`, `send`, `create_request_supply_router`, явный маршрут `/api/requests/{request_id}/handoff`. Вложения скачиваются через защищённые маршруты. Вызов передачи требует отдельной проверки.
- `crm_repository.py`: `create_local_client`, `create_local_lead_for_actor`, `list_contacts_for_client_ids_for_actor`, `_require_client_access`. Записи для двух компаний должны создаваться в своей БД через свои правила. `bank_parser.valid_inn` проверяет контрольное число.
- `stock_sync_api._app_lifespan`: существующий вариант опроса с asyncio, локальным stop event и проверкой членства. Mail API регистрируется отдельно. Работающего web push в текущих файлах API и frontend поиском не выявлено. Для снабжения есть уведомления Telegram, это отдельный канал.
- `pilot/mail/production/acceptance/run.py synthetic`: выделенный Compose, сгенерированные TLS, тестовые ящики и временные данные. `docs/crm-mail-release.md` описывает запуск и условия релиза. `tests/auth/test_mail_accounts.py`, `test_mail_bridge.py` и `pilot/mail/production/acceptance/roundcube.spec.cjs` проверяют существующую почту.

Автономные разбор и сопоставление не зависят от почтовых маршрутов, хранилища и UI. Worker и новый API после подтверждения плана должны встраиваться рядом с общим кодом. Любые необходимые поправки в общий код почты отложены до релиза унификации.
