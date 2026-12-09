# Рабочий процесс frontend

Каноническая линия разработки — main, исходники — sm-techno-web. Каждая задача начинается от свежего origin/main в отдельной codex-ветке и worktree/клоне, проходит тесты и PR в main. Постоянной develop нет.

Команды: [README](../README.md), правила: [AGENTS](../AGENTS.md), интеграция/архив: [release-workflow](release-workflow.md).

Исполнитель проводит штатную выкладку по проверенному SHA из `main` согласно [порядку выпуска](release-workflow.md). Перед выкладкой проверяются целевой контур, доступ и SHA работающего сервиса. Sites и Vercel исключены из публикации. Git deployments отключены в обеих Vercel-конфигурациях.

[Фактический аудит контуров](deployment-source-of-truth.md). Старые планы в docs/superpowers — исторические, не инструкции для нового выпуска.
