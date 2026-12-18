# Задачи реализации SmartFarm MVP

Входные документы: [спецификация](spec.md), [план](plan.md), [решения](research.md), [данные](data-model.md), контракты [Web](contracts/web.md) и [tick](contracts/tick.md), [quickstart](quickstart.md).

`Txxx` — шаг Spec Kit. `DB-xx`, `BE-xx`, `SIM-xx`, `UI-xx` — исходные ID из [backlog](../../03_execution/02_backlog.md). Составной ID закрывается после всех связанных шагов. `[P]` отмечает независимую подготовку задачи в её файлах. Номера группируют сценарии. Начало работ и приёмка определяются [очередью для четырёх ролей](#очередь-для-четырёх-ролей) и [зависимостями](#зависимости-и-владельцы). Проверки E01–E15 описаны в [тест-плане](../../04_quality/01_test_plan.md).

Клиентский прогон открытых задач UI-03–UI-08 и входа описан в [браузерной приёмке](../../tests/e2e/acceptance.md). Задачи с зависимостями от BE/DB/SIM закрываются после прогона на реальных компонентах.

## Фаза 1. Подготовка

- [x] T001 [P] DB-01 — Уточнить владельцев ограничений, ER и сигнатуры routines в `docs/er.md` и `docs/decisions/001-data-contract.md` по [схеме](../../02_architecture/02_database.md). Подтвердить 15 таблиц и общее правило блокировок.
- [x] T002 [P] BE-01 — Зафиксировать Python 3.12, зависимости FastAPI/Pydantic/psycopg/pytest, настройки, `HTTP_PORT` для локального порта и раздельные `DATABASE_URL` и `TEST_DATABASE_URL` в `requirements.txt`, `.env.example`, `app/settings.py`. Подготовить загрузку настроек без секретов в логах.
- [x] T003 [P] UI-01 — Описать связь шести страниц с API и подготовить фикстуры для loading, empty, offline и ошибок в `frontend/src/api/fixtures.ts` и `docs/ui_routes.md`. Поля взять из [REST-контракта](../../02_architecture/03_api.md).
- [x] T004 BE-02 — Подготовить `Dockerfile`, `compose.yaml`, `scripts/start_backend.sh` и runner версионированных миграций в `scripts/migrate.py`. Сборка React через npm lockfile, PostgreSQL 16 с томом и healthcheck, startup миграции и seed, backend на localhost через `HTTP_PORT`, отдельные ресурсы по имени Compose-проекта, worker после backend readiness.
- [x] T005 [P] UI-02 — Расширить существующую точку React в `frontend/src/main.tsx`, `frontend/src/App.tsx` и `frontend/src/styles.css`: регистрация шести путей и стартовых компонентов в `frontend/src/pages/`, общий клиент в `frontend/src/api/client.ts`, настраиваемый адрес локального API через `VITE_API_TARGET` в `frontend/vite.config.ts`, общая оболочка, адаптивность 768–1280 px и dashboard на fixtures.

## Фаза 2. Общая основа

- [x] T006 DB-02 — Реализовать 15 таблиц, FK, CHECK и частичные UNIQUE в `sql/migrations/001_schema.sql` и `sql/migrations/002_constraints.sql`. Применить [ограничения каждой сущности](data-model.md#модель-данных-smartfarm), включая одну ACTIVE посадку, один открытый запуск и одно активное событие на код и область.
- [x] T007 DB-04 — Реализовать `refill_water`, `consume_water`, баланс и неизменяемость журнала в `sql/migrations/003_routines.sql`. Проверять ключ до INSERT; `quantity > 0`, `unit_price ≥ 0`, REFILL только WATER_L без запуска, USE с запуском, энергия только USE, баланс ≥ 0. Провести smoke до seed.
- [x] T008 DB-03 — Реализовать `sql/seed.sql` и `scripts/seed.py`. Seed 42, tick 0, PAUSED, AUTO, A/B/C по 20 растений, D свободна, 8 чтений на t0, начальные 180 л через REFILL. Обычный запуск применяет seed один раз, явный reset требует подтверждения.
- [x] T009 [P] BE-01 — Собрать приложение, роутеры, подключения, общий lock и обработчик ошибок в `app/main.py`, `app/db.py`, `app/errors.py`, `app/api/health.py`. Проверить JSON error envelope, 503 при потере БД, SPA assets и маршруты с отдельными API/Swagger.
- [x] T010 DB-02/DB-03 — Настроить PostgreSQL-фикстуры и smoke в `tests/conftest.py`, `tests/integration/test_migrations.py`. Проверить отдельный DSN, первичное/повторное применение, CHECK/FK/UNIQUE, seed и отсутствие повторного пополнения.
- [x] T011 [P] DB-06 — Создать latest/overview в `sql/migrations/004_views.sql` и проверить их в `tests/integration/test_views.py`. Датчики без readings остаются в ответе, `is_on` следует из открытого запуска, снимок без дубликатов.

## Фаза 3. US1 — мониторинг и автоматика (приоритет 1)

**Независимая проверка.** Чистый seed → dashboard → один шаг → 08:05, 175 л, насос A, вентилятор B. Пройти E03–E07, проверить отсутствие readings при offline и частичный расход.

- [x] T012 [P] [US1] BE-05/BE-06 — Описать ожидаемые ответы для dashboard/readings/step/режимов и ошибок в `tests/contract/test_simulation_api.py`. Проверить null и stale, сортировку, лимит 10 000, 202, 409 и 422.
- [x] T013 [P] [US1] SIM-01 — Реализовать формулы и воспроизводимый RNG seed/tick/zone в `simulation/model.py` с тестами в `tests/unit/test_model.py`: диапазоны среды, эффект воды/вентиляции и повторяемость.
- [x] T014 [US1] SIM-02 — Реализовать `simulation/rules.py` и `tests/unit/test_rules.py`: пороги включения/выключения включительны, между ними сохраняется состояние, AUTO/MANUAL подчиняются ограничениям на посадку, датчик и воду.
- [x] T015 [US1] SIM-03 — Реализовать атомарный тик в `simulation/tick.py` и `simulation/repository.py`, проверить `tests/integration/test_tick.py`. Первый lock по state, t1 = t0 + 5 минут, показания исправных датчиков, pending сбрасывается только при commit, пауза без pending сохраняет t0.
- [x] T016 [P] [US1] BE-05 — Реализовать dashboard, zone overview и readings в `app/api/monitoring.py`, `app/schemas/monitoring.py`, `app/repositories/monitoring.py`. Читать согласованный снимок, отдавать [DTO и диапазоны](contracts/web.md#наблюдаемое-поведение).
- [x] T017 [P] [US1] BE-06 — Реализовать GET simulation и POST step в `app/api/simulation.py`, `app/schemas/simulation.py`, `app/services/simulation.py`. Применить общий lock, 202 pending, 409 при RUNNING и при повторном ожидающем шаге.
- [x] T018 [US1] SIM-06 — Собрать `simulation/worker.py` и `tests/integration/test_worker.py`: живой шаг для CP1, реальный heartbeat на паузе, один активный цикл, backoff/reconnect и остановка по SIGTERM. Убедиться, что рестарт сохраняет tick.
- [x] T019 [US1] UI-04 — Подключить live dashboard, историю зоны и одиночный шаг в `frontend/src/pages/Dashboard.tsx`, `frontend/src/pages/Zone.tsx`. Опрос без наложения, stale и empty, pending до реального продвижения времени.
- [x] T020 [US1] SIM-04 — Реализовать открытие и закрытие запусков и ресурсный учёт в `simulation/operations.py`, подключить в `simulation/tick.py` и проверить в `tests/integration/test_equipment_usage.py`. Расход в t0, эффект от списанных литров, время частичного полива, энергию посчитать по фактической длительности, остановить насос на цели или при пустом баке. E05/E06 проверяют полив и охлаждение.
- [x] T021 [US1] SIM-05 — Реализовать `simulation/scenarios.py`, `simulation/alerts.py`, подключить их в `simulation/tick.py` и добавить `tests/integration/test_scenarios.py`. NORMAL/DRY/HOT/SENSOR_OFFLINE, одноразовый вход в DRY/HOT, пропуск влажности при OFFLINE, строгие границы LOW/HIGH, дедупликация и восстановление.
- [x] T022 [US1] BE-06 — Завершить mode/scenario и команды оборудования в `app/api/simulation.py`, `app/api/equipment.py`, `app/services/equipment.py`. RUNNING при pending даёт 409, смена режима закрывает прежний запуск, MANUAL ON проверяет свежесть и запас, повтор ON не дублирует запуск. Проверить E07.
- [x] T023 [US1] UI-04 — Добавить запуск, паузу, сценарии и AUTO/MANUAL в `frontend/src/pages/Dashboard.tsx`, `frontend/src/pages/Zone.tsx`, `frontend/src/components/EquipmentControls.tsx`. Показывать параметры, текущий статус и ошибки с сохранением введённых значений.
- [x] T024 [US1] SIM-07 — Выполнить демо с первым шагом и повторный прогон в `tests/integration/test_replay.py`; результаты E03–E07 внести в `docs/evidence/us1.md`. Демо и первичный replay нужны к CP2. Финальный replay входит в T043.

## Фаза 4. US2 — посадки и сборы (приоритет 2)

**Независимая проверка.** На паузе создать и удалить чистую зону, провести посадку в D, проверить конфликт второй посадки, записать два сбора, завершить. E01/E02/E11.

- [x] T025 [P] [US2] BE-03/BE-04 — Описать contract cases CRUD и lifecycle в `tests/contract/test_farm_api.py`, `tests/contract/test_plantings_api.py`: 201/204, 404/409/422, обязательные DTO, запрет удаления используемых записей и нового сбора после завершения.
- [x] T026 [P] [US2] DB-05 — Реализовать `finish_planting` в `sql/migrations/005_planting_finish.sql` и `tests/integration/test_planting_lifecycle.py`. FINISHED допускается без сбора, очищает ручные запросы и закрывает открытые запуски.
- [x] T027 [P] [US2] BE-03 — Реализовать GET farm и CRUD зон/культур в `app/api/farm.py`, `app/api/crops.py`, `app/services/farm.py`, `app/repositories/farm.py`, `app/schemas/farm.py`. Имя 1–100 после trim, площадь > 0, пороги культуры упорядочены. Новая зона получает 2 датчика и 2 устройства, имеющая историю защищена.
- [x] T028 [US2] BE-04 — Реализовать GET/POST/PATCH посадок в `app/api/plantings.py`, `app/services/plantings.py`, `app/repositories/plantings.py`, `app/schemas/plantings.py`. `quantity > 0`, одна ACTIVE, план = площадь × норма, дата по model clock, snapshot неизменяем при изменении культуры.
- [x] T029 [US2] UI-03 — Подключить формы в `frontend/src/pages/Farm.tsx`, `frontend/src/components/PlantingForm.tsx` и `frontend/src/pages/Zone.tsx`. Подготовить CRUD по JSON-фикстурам, затем переключить на API. E01/E02: создание и удаление чистой зоны до первого тика, ошибки 409/422, создание посадки и изменение количества.
- [x] T030 [US2] BE-04 — Добавить сборы и завершение в `app/api/plantings.py`, `app/services/plantings.py`, `app/schemas/plantings.py`. `total_kg > 0`, `0 ≤ waste_kg ≤ total_kg`, сбор только в ACTIVE, команда завершения вызывает SQL-процедуру под общим lock.
- [x] T031 [US2] UI-06 — Добавить историю сборов, формы и подтверждение завершения в `frontend/src/components/HarvestPanel.tsx` и `frontend/src/pages/Zone.tsx`. Сохранить историю при освобождении зоны.
- [x] T032 [US2] DB-05/BE-04/UI-06 — Выполнить E01/E02/E11 и записать результат в `docs/evidence/us2.md`, сверить lifecycle по существующему тесту `tests/integration/test_planting_lifecycle.py`. Сборы 12/2 и 4/1 дают 13 кг годного и 3 кг брака.

## Фаза 5. US3 — ресурсы, события и отчёты (приоритет 3)

**Независимая проверка.** Fixture E08 для повторного пополнения, E10 для переходов предупреждения, E12 для отчёта с известными числами.

- [x] T033 [P] [US3] BE-07/BE-08 — Описать contract cases через `tests/contract/test_resources_api.py`, `tests/contract/test_reports_api.py`: пагинация, UUID, 409, ack, два DTO отчётов, null и пустой диапазон.
- [x] T034 [P] [US3] DB-04 — Закрыть E08/E09 в `tests/integration/test_resources.py` и `tests/integration/test_concurrency.py`. Два конкурентных REFILL с одним ключом создают одну запись, две активные посадки в одной зоне невозможны, fault после ledger откатывает время и баланс.
- [x] T035 [P] [US3] DB-06 — Создать `v_planting_harvest` в `sql/migrations/006_harvest_view.sql`, добавить проверку `tests/integration/test_harvest_view.py`. Агрегировать total/waste/good и вычислить yield и completion без умножения плана.
- [x] T036 [US3] DB-07 — Реализовать оба отчёта в `sql/reports/analytics.sql` и E12 в `tests/integration/test_analytics.py`. `[from,to)`, предагрегация фактов, только USE в расходе, partial runtime, weighted %, null при отсутствии измерений, отдельный whole-cycle.
- [x] T037 [P] [US3] BE-07 — Реализовать ресурсы, журнал, refill, список alerts и ack в `app/api/resources.py`, `app/api/alerts.py`, `app/services/resources.py`, `app/repositories/resources.py`, `app/schemas/resources.py`. Повтор refill отдаёт прежнюю movement и актуальный баланс, ack не закрывает событие.
- [x] T038 [P] [US3] BE-08 — Реализовать отчёты и фильтры в `app/api/reports.py`, `app/repositories/reports.py`, `app/schemas/reports.py`; запросы в SQL, JSON number и показатели по [контракту](contracts/web.md).
- [x] T039 [P] [US3] UI-05 — Реализовать `frontend/src/pages/Resources.tsx` и `frontend/src/pages/Alerts.tsx`: баланс, фильтр журнала, сохранение UUID при retry, активные/исторические события и подтверждение.
- [x] T040 [P] [US3] UI-07 — Реализовать `frontend/src/pages/Reports.tsx` и SQL-сверку `docs/ui_query.sql`. Фильтр зоны и периода, показатели и отдельный план/факт за цикл, суммы и пустые состояния по E12.
- [x] T041 [US3] DB-07/BE-07/BE-08/UI-05/UI-07 — Выполнить E08/E10/E12 и записать результат в `docs/evidence/us3.md`. Сверить E12 (10 л, 0,1333 кВт·ч, 13 кг годного, 25% вне нормы) с UI и PostgreSQL.

## Фаза 6. Интеграция и защита

- [x] T042 [P] DB-08 — Подготовить исполняемые примеры CRUD, WHERE + JOIN 3+ таблиц, nested SELECT, JOIN, GROUP BY, trigger/CALL и оконную функцию в `sql/reports/course_examples.sql`. Прогнать на тестовой БД до CP2.
- [x] T043 [P] SIM-07/SIM-08 — Повторить финальный replay, проверить гистерезис, сбой и возобновление worker под PostgreSQL в `tests/integration/test_worker_regression.py`; записать ограничения модели в `docs/simulation_limits.md`.
- [ ] T044 BE-01/BE-02 — Скоординировать приёмку CP1 и заполнить `docs/evidence/cp1.md`: Compose, E01–E03, одиночный E04, результаты по одному SHA. Принимать до окончания остальных работ US1/US2.
- [ ] T045 Координация CP2 — Прогнать E01–E12 и E14–E15 в `docs/evidence/cp2.md`. Заморозить функциональность после приёмки.
- [x] T046 [P] DB-08 — Подготовить 50 000+ readings в `scripts/generate_history.py` и записать EXPLAIN до и после выбранного индекса в `docs/evidence/explain.md`. Объём, планы и измерения фиксировать в тестовой БД.
- [x] T047 [P] DB-09 — Актуализировать ER и поля в `docs/er.md`, экспортировать `docs/er.svg`, собрать SQL-доказательства по [требованиям курсовой](../../04_quality/02_course_requirements.md).
- [x] T048 [P] UI-08 — Проверить фокус, адаптивность, loading/empty/offline и ошибки, сохранить скриншоты в `docs/screenshots/` и обновить `tests/e2e/acceptance.md`.
- [ ] T049 BE-09 — Выполнить clean clone и E01–E15, проверить сохранение state и отсутствие дублей, обновить `README.md` и заполнить `docs/evidence/cp3.md`. Собрать скринкаст и материалы для приёмки.

## Сквозные задачи входа оператора

- [x] T050 [P] BE-10 — Реализовать настройки, подготовку хеша и ключа, подпись, проверку JWT и ограничение входа в `app/auth.py`, `app/settings.py`, `scripts/setup_operator.py` и `.env.example`. Тестировать неверные настройки и срок JWT по реальному UTC.
- [x] T051 BE-10 — Реализовать `POST /auth/login` и общую защиту маршрутов в `app/api/auth.py` и `app/main.py`. Оставить health доступным. Покрыть неверные credentials, алгоритм, подпись, claims, срок и отсутствие предметных операций в `tests/contract/test_auth_api.py`.
- [x] T052 [P] UI-09 — Добавить `/login`, форму и React-сессию в `frontend/src/pages/Login.tsx`, `frontend/src/App.tsx` и `frontend/src/api/client.ts`. При 401, истечении или выходе отменять защищённые запросы и очищать отображаемые данные. Начать можно по REST-контракту с фикстурами.
- [x] T053 BE-10/UI-09 — Прогнать E14/E15 с FastAPI, включая прямой маршрут, отказ неавторизованной мутации, истечение, выход и перезагрузку. Расширить `frontend/tests/smartfarm.spec.ts` и зафиксировать результат в `tests/e2e/acceptance.md`.

Серверные проверки собраны в `tests/contract/test_auth_api.py` и
`tests/integration/test_live_contract.py`. Протоколы
[CP1](../../docs/evidence/cp1.md), [CP2](../../docs/evidence/cp2.md) и
[развёртывания CP3](../../docs/evidence/cp3.md) фиксируют локальные результаты.
Формальные контрольные точки T044, T045 и T049 проходят на общем SHA команды.

## Поддержка нескольких ферм и обновлённый интерфейс

- [x] T054 [P] [US4] DB — Добавить уникальность названия и стартовые значения в `sql/migrations/009_farms.sql`. Ограничить отчётные выборки и модельное время выбранной фермы в `sql/reports/analytics.sql` и `sql/reports/plantings.sql`.
- [x] T055 [US4] BE — Добавить список, создание и переименование в `app/api/farm.py` и проверку названий в `app/schemas.py`. Создавать ферму, часы и баланс транзакционно. Проверить старый `GET /farm`.
- [x] T056 [US4] BE — Применить контекст фермы к `app/api/monitoring.py`, `app/api/controls.py`, `app/api/plantings.py`, `app/api/resources.py` и каталогам. Общие чтения dashboard и alerts допускают `farm=all`.
- [x] T057 [P] [US4] SIM — Обходить фермы отдельными транзакциями в `simulation/worker.py`, передать ID в `simulation/tick.py` и привязать блокировку состояния к ферме.
- [x] T058 [P] [US4] UI — Подключить список ферм слева, каталог с поиском и фильтром, карточку фермы и формы создания и переименования в `frontend/src/App.tsx`, `frontend/src/components/WorkspaceNav.tsx`, `frontend/src/pages/Farms.tsx` и `frontend/src/api/client.ts`.
- [x] T059 [US2] UI — Отразить текущие функции редактора площадей, визуальной схемы и редактирования сортов в сценариях и маршрутах. Проверки в `frontend/tests/workspace.demo.ts`, `frontend/tests/smartfarm.live.ts` и `docs/ui_routes.md`.
- [x] T060 [US4] BE/UI — Прогнать изоляцию на PostgreSQL в `tests/integration/test_live_contract.py`, создание и переключение на ширине 360 px в `frontend/tests/smartfarm.live.ts`, а также регрессии демо и контрактных моков.

| Задача | Роль | Нужно к приёмке |
| --- | --- | --- |
| T054 | DB | Согласованные связи `farm → greenhouse → zone` |
| T055 | BE | T054 |
| T056 | BE | T054, T055 |
| T057 | SIM | Контракт блокировки `lock_state(db, farm_id)` |
| T058 | UI | Формат каталога и адреса можно реализовать по контрактным фикстурам |
| T059 | UI | Включённый редактор и сортовой справочник |
| T060 | BE/UI | T054–T059 |

## Очередь для четырёх ролей

[Актуальные карточки ролей](../../docs/team/README.md) связывают ID ниже с фактическими файлами, командами проверки и готовыми промптами.

Каждый участник берёт одну роль и начинает с первой задачи своей колонки. Работа по фикстурам или согласованной сигнатуре может идти сразу. Критерии приёмки с живой БД и приложением указаны в отдельной таблице.

| Когда | DB | BE | SIM | UI |
| --- | --- | --- | --- | --- |
| **Сразу** | **T001** — схема и сигнатуры. Затем T006 | **T002** — настройки. Затем T004 и T009; параллельно с DDL можно подготовить T012/T025/T033 | **T013** — формулы и тесты. Затем T014 и подготовка T015/T018 по контракту | **T003** — JSON-фикстуры и карта экранов. Затем T005 и подготовка форм T029 |
| **До CP1** | T007 → T008 → T010; после этого T011. Передавать таблицы и сигнатуры по мере готовности | T017 и T027 → T028, T016 после views. Вести интеграцию T044 | T015 → T018 на PostgreSQL. Если ждёте БД, готовьте расчёт ресурса T020 и сценарии T021 в своих модулях | T019 → T029: подключить обзор, шаг и CRUD. Черновики компонентов T023/T031/T039/T040 можно готовить по фикстурам |
| **От CP1 до CP2** | T026 → T035 → T036; T034 после реальных списаний и посадок. Черновик SQL-доказательств T042 | T022, T030, T037 и T038 по готовности зависимостей; T050 → T051 и совместный прогон T053, координация T045 | T020 → T021 → T024; по мере готовности T034 начать T043 | После T029 подключить T023 → T031; T039 и T040 подключать по готовности API. Зафиксировать результаты T032/T041, подключить вход T052 и прогнать T053 |
| **После CP2** | T046 → T047 | T049 после доказательств от остальных | Завершить replay и регрессию T043 | T048 со скриншотами и браузерными проверками |

### Права на файлы и передача результатов

| Владелец | Основные файлы | Что передаёт |
| --- | --- | --- |
| DB | `sql/**`, `scripts/seed.py`, `scripts/generate_history.py`, `tests/conftest.py` и DB-интеграция | DDL, seed, views, сигнатуры процедур и эталонные числа отчёта. Порядок миграций 004 → 005 → 006 ведёт один владелец. |
| BE | `app/**`, `compose.yaml`, `Dockerfile`, `requirements.txt`, `.env.example`, `scripts/migrate.py`, `scripts/start_backend.sh`, `tests/contract/**` | JSON, ошибки и статусы из REST-контракта, примеры ответа с живой БД, конфигурация запуска. |
| SIM | `simulation/**`, тесты модели и worker, `docs/evidence/us1.md` | Воспроизводимый тик, состояния оборудования и коды событий. SIM подключает изменения в `simulation/tick.py` в порядке T015 → T020 → T021. |
| UI | `frontend/**`, `docs/ui_routes.md`, `docs/ui_query.sql`, `tests/e2e/acceptance.md` и доказательства US2/US3 | Экраны, контрактные фикстуры и шаги браузерной приёмки. UI подключает изменения в `Zone.tsx` в порядке T019 → T029 → T023 → T031. |

- У каждого участника своя ветка и, на общем компьютере, свой worktree. У локальных окружений отдельные `COMPOSE_PROJECT_NAME`, `HTTP_PORT` и тестовые DSN. Тестовые фикстуры привязаны к БД участника. На одном компьютере можно выделить порты 8101–8104 и задать соответствующий `VITE_API_TARGET` для локального React. На разных компьютерах подойдёт общий порт по умолчанию.
- Любой участник может запустить существующие тесты соседней роли. Исправления файлов общего слоя идут через владельца соответствующей строки. На гейтах BE собирает результаты в отдельные `cp1.md`, `cp2.md` и `cp3.md`.
- Вспомогательные проверки T012/T025/T033 можно писать по спецификации, пока нет маршрутов. При включении таких тестов в общий прогон проверить зелёный результат вместе с соответствующей реализацией. Моки UI и временные SQL-адаптеры используются для разработки. Приёмку закрывают проверки на реальных FastAPI, PostgreSQL и worker.

## Зависимости и владельцы

В колонке «Нужно к приёмке» перечислены прямые зависимости. Их можно готовить параллельно, пока стабильна граница между модулями. При общей приёмке использовать одну согласованную сборку.

| Задача | Ведущий | Нужно к приёмке |
| --- | --- | --- |
| T001 | DB | — |
| T002 | BE | — |
| T003 | UI | — |
| T004 | BE | T002 |
| T005 | UI | T003 |
| T006 | DB | T001 |
| T007 | DB | T006 |
| T008 | DB | T007 |
| T009 | BE | T002 |
| T010 | DB | T004, T008, T009 |
| T011 | DB | T010 |
| T012 | BE | — |
| T013 | SIM | — |
| T014 | SIM | T013 |
| T015 | SIM | T010, T014 |
| T016 | BE | T009, T011, T012 |
| T017 | BE | T010, T012 |
| T018 | SIM | T004, T015 |
| T019 | UI | T005, T016, T017, T018 |
| T020 | SIM | T015 |
| T021 | SIM | T020 |
| T022 | BE | T017, T021 |
| T023 | UI | T022, T029 |
| T024 | SIM | T021, T023 |
| T025 | BE | — |
| T026 | DB | T011 |
| T027 | BE | T010, T025 |
| T028 | BE | T027 |
| T029 | UI | T019, T028 |
| T030 | BE | T026, T028 |
| T031 | UI | T023, T030 |
| T032 | UI | T031 |
| T033 | BE | — |
| T034 | DB | T020, T028 |
| T035 | DB | T026 |
| T036 | DB | T035 |
| T037 | BE | T009, T021, T033 |
| T038 | BE | T009, T033, T036 |
| T039 | UI | T019, T037 |
| T040 | UI | T019, T038 |
| T041 | UI | T034, T039, T040 |
| T042 | DB | T008, T026 |
| T043 | SIM | T024, T034 |
| T044 | BE | T029 |
| T045 | BE | T024, T032, T041, T042, T044, T053 |
| T046 | DB | T036, T042 |
| T047 | DB | T046 |
| T048 | UI | T045 |
| T049 | BE | T043, T047, T048 |
| T050 | BE | T002 |
| T051 | BE | T004, T009, T050 |
| T052 | UI | T005 |
| T053 | BE | T016, T037, T051, T052 |

### Общие гейты

- **CP1** — T044. Готовность E01–E03 и одного шага E04. Цепочки схемы/seed, настоящего тика, API и форм сходятся в T029.
- **CP2** — T045. Три пользовательских сценария и вход, проверки E01–E12 и E14–E15, черновой SQL для защиты. После приёмки замораживается функциональность.
- **CP3** — T049. Отдельный запуск с чистого клона, E01–E15, ER, SQL-доказательства и скринкаст. Допуск к релизу подтверждает команда.

## Покрытие требований

| Требования и критерии | Задачи |
| --- | --- |
| FR-001 — структура, CRUD зон и культур | T027, T029, T032 |
| FR-002 — посадки и сборы | T026, T028–T032 |
| FR-003 — датчики и история | T011, T015, T016, T019 |
| FR-004 — время, пауза, шаг и повторяемость | T013, T015, T017–T019, T022, T024 |
| FR-005 — сценарии среды | T021–T024 |
| FR-006 — режимы, пороги и безопасность | T014, T020–T024 |
| FR-007 — вода и энергия | T007, T020, T034, T037, T039, T041 |
| FR-008 — предупреждения | T021, T037, T039, T041 |
| FR-009 — отчёты | T035, T036, T038, T040, T041 |
| FR-010 — рабочие экраны, русский интерфейс и московское время | T005, T019, T023, T029, T031, T039, T040, T048, T058 |
| FR-011 — локальный запуск и изоляция тестов | T002, T004, T008, T010, T044, T049 |
| FR-012 — вход и защищённый доступ | T050–T053 |
| FR-013–FR-014 — выбор, управление и изоляция ферм | T054–T058, T060 |
| FR-015–FR-016 — схема теплицы, сорта, профиль и оформление | T048, T052, T058, T059 |
| SC-001 — демоданные | T008, T010, T044 |
| SC-002 — первый шаг и сценарии | T015, T020–T024 |
| SC-003 — повторяемость | T013, T024, T043 |
| SC-004 — контрольный отчёт | T036, T041 |
| SC-005 — E01–E15 и перезапуск | T044, T045, T049 |
| SC-006 — вход, отказ и истечение | T051–T053 |
| SC-007–SC-009 — проверка нескольких ферм, редактора и сортов | T059, T060 |
