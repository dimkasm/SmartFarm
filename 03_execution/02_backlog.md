# 02. Backlog, зависимости, оценка

Все 36 задач — P0. P1 не планируется в этом спринте. Дни D1–D7 = 11–17 декабря. Гейт закрытия относится к полному ID; промежуточные обязательные результаты составных задач определены в `04_checkpoints.md`. Часы — оценка самостоятельной работы, без гарантии; выделены дополнительные часы на review/баги. Зависимость означает завершенный контракт или интегрированный артефакт, указанное `*` = можно начинать с mock, но завершить только после зависимости. G0 = согласование D1.

| ID | Задача и результат | Зависит от | Дни | Гейт закрытия | Часы | Приемка |
|---|---|---|---|---|---:|---|
| DB-01 | ER, словарь, ADR snapshot и constraints | G0 | 1 | CP1 | 4 | 15 таблиц, FK, ER утверждены |
| DB-02 | 001/002 DDL, индексы, миграции | DB-01 | 1–2 | CP1 | 6 | fresh apply, constraints tests |
| DB-03 | Seed/reset, Python scripts | DB-02 | 2 | CP1 | 4 | 2 теплицы, 4 зоны, 180 л, t0 |
| DB-04 | Ledger, refill/consume, trigger, immutable | DB-02 | 2–4 | CP2 | 7 | E08/E09, rollback, retry |
| DB-05 | Finish procedure, lifecycle invariants | DB-02 | 3–4 | CP2 | 4 | E02/E11, unique, finish |
| DB-06 | Latest/overview/harvest views | DB-02,DB-03 | 3–4 | CP2 | 4 | no fan-out, empty cases |
| DB-07 | Zone/planting analytics SQL + fixtures | DB-04,DB-06 | 4–5 | CP2 | 7 | E12 known numbers |
| DB-08 | Course examples, history generator + EXPLAIN | DB-02,DB-07 | 5–6 | CP3 | 5 | SQL demo, measured plan |
| DB-09 | ER final, docs, review/release | DB-01…08 | 6–7 | CP3 | 5 | final diagram, evidence |
| BE-01 | Repo, settings, FastAPI skeleton, db helper | G0 | 1 | CP1 | 5 | health, config, tests setup |
| BE-02 | Compose, migration command, env | DB-02*,BE-01 | 1–2 | CP1 | 5 | fresh start DB/API/worker placeholder |
| BE-03 | Farm/zones/crops CRUD + DTO | DB-02*,BE-01 | 2–3 | CP1 | 6 | E01,E02 culture CRUD |
| BE-04 | Plantings, harvest, finish API | DB-05*,BE-03 | 2–5 | CP2 | 6 | E02,E11, error mapping |
| BE-05 | Dashboard, zone/readings endpoints | DB-06*,BE-03 | 2–3 | CP1 | 5 | E03, OpenAPI, latest/null |
| BE-06 | Simulation mode/step/scenario, equipment commands | SIM-02,DB-02 | 3–5 | CP2 | 6 | E04,E07, common lock |
| BE-07 | Resources + alerts endpoints | DB-04*,SIM-05* | 4–5 | CP2 | 4 | E08,E10, retry |
| BE-08 | Reports endpoints and integration | DB-07*,BE-05 | 4–5 | CP2 | 4 | E12, DTO matches |
| BE-09 | Clean compose, error/log review, release | BE-01…08 | 6–7 | CP3 | 6 | clean run, tests, demo |
| BE-10 | JWT login, конфигурация учётных данных, защита REST и тесты | BE-01,BE-02 | 4–5 | CP2 | 5 | E14/E15, единый 401, лимит попыток |
| SIM-01 | Dataclasses, tick math, deterministic RNG | G0 | 1–2 | CP1 | 5 | model unit tests |
| SIM-02 | Hysteresis, MANUAL + safety rules | SIM-01 | 1–2 | CP1 | 5 | boundary tests, agreed API policy |
| SIM-03 | Worker repository + atomic tick | DB-02*,SIM-02 | 2–3 | CP1 | 7 | lock, time, rollback |
| SIM-04 | Equipment runs + ledger + energy | DB-04,SIM-03 | 3–4 | CP2 | 7 | E05/06/08/09, partial water |
| SIM-05 | Scenarios, alerts, offline/recovery | SIM-03,SIM-04 | 4–5 | CP2 | 6 | E04/E10, no duplicate alerts |
| SIM-06 | Loop, heartbeat, lifecycle in Compose | SIM-03,BE-02 | 4–5 | CP2 | 4 | paused heartbeat, restart |
| SIM-07 | Golden demo, deterministic history support | SIM-04,SIM-05 | 5–6 | CP3 | 5 | replay same result |
| SIM-08 | Edge cases, performance, review, docs | SIM-01…07 | 6–7 | CP3 | 6 | integration regression |
| UI-01 | UX flows, design system, API fixtures | G0 | 1 | CP1 | 5 | all 6 pages sketched, mocks |
| UI-02 | React SPA, CSS, навигация и mock dashboard | UI-01,BE-01* | 1–2 | CP1 | 5 | навигация, адаптивность, прямой переход, сборка |
| UI-03 | Farm + crops + plantings forms | BE-03*,BE-04* | 2–3 | CP1 | 7 | E01/E02, validation/error |
| UI-04 | Zone graphs, equipment/step/scenario controls | BE-05*,BE-06* | 2–5 | CP2 | 8 | E03/E04/E07 live |
| UI-05 | Resource and alert screens | BE-07* | 4–5 | CP2 | 5 | E08/E10, retry key |
| UI-06 | Harvest/finish UI | BE-04* | 4–5 | CP2 | 3 | E11, confirmation |
| UI-07 | Reports + SQL read-only query | BE-08*,DB-07* | 4–5 | CP2 | 5 | E12, known totals, joins query |
| UI-08 | UX polish, E2E checklist, screenshots/release | UI-01…07 | 6–7 | CP3 | 6 | all paths, empty/offline, demo |
| UI-09 | Экран входа, сессия React, Bearer, выход и обработка истечения | UI-02,BE-10* | 4–5 | CP2 | 3 | E14/E15, исходный экран и очистка данных |

## Нагрузка
| Роль | Оценка, ч | Включая review/release |
|---|---:|---|
| DB | 46 | DB-09 |
| BE | 52 | BE-09 |
| SIM | 45 | SIM-08 |
| UI | 47 | UI-08 |
Итого 190 человеко-часов, включая предложенные 8 часов на JWT-вход сверх исходных 182. За семь дней: DB 6,6; BE 7,4; SIM 6,4; UI 6,7 ч/день. До CP2 планировать повышенную загрузку (около 7–8 ч/день, включая review), в D6–D7 — оставшиеся работы и регрессия. Обновлённую загрузку BE и UI подтвердить на ближайшей синхронизации, при необходимости перераспределить интеграционную помощь. Отдельного резервного дня нет.

## Критический путь и параллельность
`DB-01 → DB-02 → DB-04 → SIM-04 → SIM-05 → BE-07 → UI-05 → CP2 → CP3` и `DB-06 → DB-07 → BE-08 → UI-07`. До появления SQL SIM пишет чистые unit tests, BE API с stub repositories, UI fixtures. Моки не считаются готовым функционалом; переход к реальным endpoints сразу после готовности. Все изменения seed/schema и contracts имеют reviewer. Вход разрабатывается параллельно: BE-10 по REST-контракту, UI-09 по фикстурам. Обе ветки сходятся на E14/E15 до CP2.

## Промежуточные поставки составных задач (не считать весь ID Done)
| ID | К CP1 (13.12) | К CP2 (15.12) / CP3 (17.12) |
|---|---|---|
| DB-04 | Реализация ledger, сигнатуры, smoke | CP2: E08/E09, rollback и concurrency |
| DB-05/06 | Ограничения активной посадки, latest/overview реально доступны | CP2: finish и harvest views с тестами |
| BE-04 | CRUD посадок без завершения/урожая, E02 | CP2: harvest/finish, E11 |
| BE-06 | Реальный GET simulation и POST step | CP2: все режимы, команды, сценарии |
| SIM-04 | Интерфейс ledger и начало интеграции | CP2: полный цикл и учет ресурсов |
| UI-04 | График, dashboard, одиночный шаг | CP2: полный экран управления |
| DB-08 | — | CP2: исполняемый черновик обязательных запросов; CP3: EXPLAIN и evidence |
| SIM-07 | — | CP2: воспроизводимое демо; CP3: история/replay regression |

Составные ID разрешается делить на PR с суффиксами `-a`, `-b`, но ID задачи остается исходным. Закрытие — только после полной приемки. При зависимости от частичного ID потребитель может использовать согласованную и уже проверенную часть. После CP2 DB-08/SIM-07 завершают только evidence/регрессию, не расширяют функциональность.
