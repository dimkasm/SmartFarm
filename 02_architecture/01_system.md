# 01. Архитектура системы

Модульный монолит + отдельный worker. Один репозиторий, одна PostgreSQL, три контейнера. Python 3.12, PostgreSQL 16, FastAPI, Pydantic, psycopg 3, Jinja2, pytest; фиксировать версии зависимостей на D1, не тратить время на обновления. SQL явно хранится в репозитории. Не использовать ORM как замену обязательным SQL-запросам.

```mermaid
flowchart LR
    U[Оператор] --> UI[Jinja2 + JS]
    UI --> API[FastAPI REST]
    API --> S[Сервисы / репозитории Python]
    S --> DB[(PostgreSQL)]
    W[Simulation worker] --> E[Python model + rules]
    E --> DB
    DB --> Q[SQL reports / views]
    Q --> S
```

## Структура будущего репозитория
```text
smartfarm/
  app/
    main.py                 # BE, регистрация API и UI
    db.py                   # BE + DB: подключения и транзакции
    api/                    # BE: farm, crops, plantings, controls, resources, reports
    services/               # BE: бизнес-операции
    repositories/           # BE: запросы CRUD и вызовы процедур
    schemas/                # BE: Pydantic DTO
    web/                    # UI: page routes, templates, static
  simulation/               # SIM: model.py, rules.py, worker.py, repository.py
  sql/
    migrations/             # DB: 001_schema.sql, 002_constraints.sql, 003_routines.sql, 004_views.sql
    reports/                # DB: analytics.sql, course_examples.sql
    seed.sql                # DB: фиксированное начальное состояние
  scripts/                  # DB: Python seed/reset, history generation, EXPLAIN demo
  tests/                    # каждый: unit/, integration/, e2e/
  docs/                     # ER, контракты, решения, доказательства курса
  Dockerfile
  compose.yaml
  requirements.txt
  .env.example
  README.md
```

## Интеграционный контракт
- DB — единственный владелец DDL и миграций, BE — REST DTO, SIM — алгоритмов, UI — визуального слоя. Изменения межмодульных контрактов только PR с уведомлением затронутых владельцев.
- API выполняет CRUD, управляет режимами и командами, читает отчеты. Worker — единственный автор шага симуляции; он не вызывает HTTP на localhost, а пишет в PostgreSQL через параметризованные SQL и общий договор транзакции.
- Worker и все изменяющие состояние операции API блокируют `simulation_state` одной фермы через `SELECT ... FOR UPDATE` **первым запросом транзакции**. Далее читают актуальное состояние. Обычные read-only запросы не блокируют строку; для согласованного снимка dashboard использовать один SQL-запрос или read-only REPEATABLE READ transaction. Простая сериализация приемлема для одной учебной фермы.
- Вся обработка одного тика выполняется одной транзакцией. Время продвигается только при commit. При исключении — rollback, лог, небольшой backoff и повтор следующего опроса. Не выполнять внешние сетевые вызовы внутри транзакции.
- API: connection per request или pool; worker: короткое соединение/транзакция на шаг. Никаких общих глобальных курсоров; параметризованные `%s`, не склеивать пользовательский SQL.
- Типы: деньги/ресурсы — Decimal/NUMERIC в БД, REST — JSON numbers (округление только на границе отображения); все даты ISO 8601 UTC. Ошибки и ограничения описаны в API/DB docs.
- `compose`: db healthcheck (pg_isready), init/migrations выполняются до backend/worker, worker стартует только после успешной миграции. Не полагаться на один sleep. Postgres volume сохраняется; reset только явно, с предупреждением.

## Рабочий цикл
1. Worker опрашивает режим ~1 раз в секунду. При PAUSED без pending ничего не меняет. В RUNNING один тик примерно каждые 2 реальные секунды; при медленной БД следующий тик не накладывается на предыдущий.
2. В рамках транзакции читает state, нормы посадок, состояния зон/оборудования, запасы; вычисляет решения.
3. Выполняет списания и записи, обновляет моделируемое время, очищает pending. UI опрашивает состояние каждые 2 секунды.
4. SQL-отчеты строятся по журналам без участия симулятора.

## Нефункциональные требования
- Развертывание на чистом клоне за один документированный набор команд. Docker Compose — обязательный результат; make-обертки опциональны.
- Тесты не используют реальные датчики, интернет или production credentials.
- 4 зоны в демо; отдельный нагрузочный seed: не менее 50 000 показаний, при возможности 100 000; сравнение плана до/после индекса (не обещать ускорение без измерения).
- Параметры подключения через .env; .env в .gitignore; только localhost binding. Не хранить секреты в логах/репозитории.
- Логи worker: tick time, duration, error; API: route/status, без секретов; при падении worker UI показывает отсутствие прогресса/heartbeat.
