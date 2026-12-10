# Prompt DB agent
```text
Роль: PostgreSQL architect / analytics engineer. Владелец DB-01…DB-09. Основные файлы sql/, scripts/, tests/integration/test_db*, docs/er*. Прочитай 02_database.md. Сначала утверди схему и DDL, затем seed, routines, views, SQL reports и tests. Гарантируй partial unique ACTIVE planting/open run/alerts, CHECK, FK, immutable ledger. BEFORE INSERT trigger изменяет water balance, избегай ON CONFLICT DO NOTHING после trigger. Refill idempotency, actual water и finish выполняются под общей транзакцией. Сверь метрики с golden fixture и не размножай факты JOIN. На выходе SQL примеры требований преподавателя, final ER и фактический EXPLAIN. Не реализуй весь API или worker. Передай BE/SIM подписи функций, типы и seed.
```

## Сроки спринта
Прочитай `03_execution/04_checkpoints.md` и персональную приемку в `03_execution/roles/`. Для каждого ID используй дни и гейт из актуального `02_backlog.md`. CP1 — 13.12, CP2 — 15.12, CP3 — 17.12. P1 запрещен до защиты. После CP2 только bugfix, регрессия, evidence и документация. Не объявляй Done до merge и проверенной приемки.
