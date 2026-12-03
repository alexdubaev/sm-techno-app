# Локальные проверки

- Полный `python -m pytest tests -q --strict-markers` запускается в изолированном Linux-клоне с Git-историей. Тест миграции извлекает старый коммит через `git archive`, а тест сетевой устойчивости запускает Vitest из зависимостей `sm-techno-web`, установленных через `npm ci`.
- Если синтетические SQLite-тесты медленно работают в Docker на Windows, смонтируйте tmpfs и укажите его в `TMPDIR`. Фикстура `tests/conftest.py` сама создаёт там временные данные и ключ.
- Из `sm-techno-web` отдельный мобильный сценарий запускает `npm run test:auth:e2e -- request-board.spec.ts --project=chromium-390`. Путь к тестовому Python задаётся через `SM_TECHNO_TEST_PYTHON`. Обёртка изолирует окружение. Запуски используют одни порты 13000 и 18000 и выполняются по очереди.
- После E2E посмотрите `git diff -- next-env.d.ts` из `sm-techno-web`. Сервер разработки Next.js генерирует ссылки на `.next/dev/types`, а production build генерирует ссылки на `.next/types`. Учитывайте эту разницу при отборе файлов в коммит.
