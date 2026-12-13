# BE · FastAPI, JWT, Docker и приёмка

Веди REST, валидацию и Compose. Ты же собираешь результаты четырёх ролей по одному SHA. Начни с доступного команде baseline, чистого запуска и проверки JWT. Сообщи остальным адрес своего тестового стенда или способ повторить запуск в их окружении.

Прочитай [REST-контракт](../../02_architecture/03_api.md), [JWT](../../02_architecture/05_authentication.md), [контракт тика](../../specs/001-smartfarm-mvp/contracts/tick.md) и [гейты](../../03_execution/04_checkpoints.md). Твоя зона — `app/**`, `compose.yaml`, `Dockerfile`, `requirements*.txt`, `.env.example`, `scripts/migrate.py`, `scripts/setup_operator.py`, `scripts/start_backend.sh`, `tests/contract/**`, общий `tests/integration/test_live_contract.py` и `docs/evidence/cp*.md`.

## Твои задачи

| Backlog / Spec Kit | Куда смотреть и что сделать | Что считать результатом |
| --- | --- | --- |
| BE-01 · T002, T009 | [settings.py](../../app/settings.py), [main.py](../../app/main.py), [db.py](../../app/db.py), [errors.py](../../app/errors.py), [health.py](../../app/api/health.py). Сверить общий lock, формат ошибок, настройки и раздачу SPA | Health доступен, при отказе БД отвечает 503, прямые UI-маршруты отдают SPA, `/api/v1` и Swagger обслуживаются отдельно |
| BE-02 · T004 | [compose.yaml](../../compose.yaml), [Dockerfile](../../Dockerfile), [migrate.py](../../scripts/migrate.py), [start_backend.sh](../../scripts/start_backend.sh) | Чистый проект с новым томом поднимает PostgreSQL, применяет миграции и seed один раз, раздаёт React. Worker дожидается backend |
| BE-03 · T025, T027 | [farm.py](../../app/api/farm.py), [schemas.py](../../app/schemas.py). Сверить зоны и культуры по HTTP | 201/204, 404/409/422 по контракту. У новой зоны два датчика и два устройства. Зону с историей удалить нельзя |
| BE-04 · T025, T028, T030 | [plantings.py](../../app/api/plantings.py), `test_farm_and_harvest_lifecycle` в [интеграции](../../tests/integration/test_live_contract.py). Согласовать SQL-процедуру с DB | Одна ACTIVE на зону, количество меняется, снимок культуры сохраняется. Сборы валидируются, завершение освобождает зону и сохраняет историю |
| BE-05 · T012, T016 | [monitoring.py](../../app/api/monitoring.py). Проверить dashboard, состояние зоны, readings и границы периода | Согласованный снимок, корректные null/stale, порядок ASC. Свыше 10 000 показаний возвращается явная ошибка |
| BE-06 · T012, T017, T022 | [controls.py](../../app/api/controls.py) и GET состояния в [monitoring.py](../../app/api/monitoring.py). Согласовать safety с SIM | Шаг отдаёт 202 и pending. Время меняет worker. Повтор шага и конфликт режима дают 409. Повтор ON не создаёт лишний запуск |
| BE-07 · T033, T037 | [resources.py](../../app/api/resources.py). Проверить баланс, журнал, фильтры, повтор UUID и подтверждение события | Retry возвращает прежний ID операции и текущий баланс. Подтверждённое событие остаётся активным. Фильтры и total согласованы |
| BE-08 · T033, T038 | Отчётные роуты в [resources.py](../../app/api/resources.py). Сверить ответ с [SQL DB](../../sql/reports/analytics.sql) и UI | E12 совпадает с DB, числовые поля приходят числами, null и границы интервала соответствуют контракту |
| BE-10 · T050, T051, T053 | [auth.py](../../app/auth.py), [API входа](../../app/api/auth.py), [настройка оператора](../../scripts/setup_operator.py), [серверные тесты](../../tests/contract/test_auth_api.py). Живой сценарий провести вместе с UI | E14/E15. Неверный или истёкший токен отклоняется до операции. Ограничение входа даёт 429. Прямой вход, выход и перезагрузка работают |
| CP1/CP2, BE-09 · **T044, T045, T049** | [CP1](../evidence/cp1.md), [CP2](../evidence/cp2.md), [CP3](../evidence/cp3.md). Собрать результаты DB, SIM и UI, провести приёмку и чистый запуск | Записаны SHA и фактический PASS/FAIL. Для CP3 задокументированы рестарты, состояние до/после, ER, SQL и скринкаст |

## Проверки и передача

```sh
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8000/api/v1/health
.venv/bin/python -m pytest -q tests/contract tests/integration
```

Используй свой порт и тестовый DSN. Передай UI URL и OpenAPI, примеры живых DTO и ошибок, SIM — поле pending и поведение ручных команд, DB — подтверждение работы миграций и вызовов SQL. Для CP3 сравни тик, остаток воды, строки показаний и журнал до и после рестартов. В общий протокол вноси результаты ролей по одному SHA.

## Промпт для Codex

```text
Ты отвечаешь за FastAPI, JWT и интеграцию SmartFarm. Прочитай docs/team/README.md, этот документ, 02_architecture/03_api.md, 02_architecture/05_authentication.md, 04_quality/01_test_plan.md и 03_execution/04_checkpoints.md. Текущий ID: [вставь ID или начни с T044]. Проверь git status и SHA. Убедись, что рабочая копия содержит сервер, миграции, worker и React. Выясни, какой общий SHA реально доступен всем.

Работай в app/**, конфигурации Compose, скриптах запуска, tests/contract/**, общем tests/integration/test_live_contract.py и протоколах CP. Проверяй договорённый DTO, параметры SQL, форматы 401/409/422/503, общий lock, атомарность и JWT. Не правь SQL, модель или React за владельцев. При расхождении дай владельцу запрос, фактический ответ и ссылку на контракт. Используй отдельный локальный стенд и тестовый DSN.

Верни ID, SHA, команды, фактические результаты, ошибки, следующий handoff и список открытых пунктов. Для гейта собери доказательства всех ролей на одном SHA. Не публикуй PR, ветки или релиз без поручения владельца.
```
