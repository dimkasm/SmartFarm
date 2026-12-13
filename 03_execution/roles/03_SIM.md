# SIM — разработчик 2 / алгоритмы, симуляция, автоматика

[Рабочая очередь, реальные файлы и промпт](../../docs/team/03-simulation.md). Ниже — первоначальная оценка спринта.

**Цель:** разработать реально работающую модель, где оборудование воздействует на условия выращивания, а не просто меняет UI. Владелец `simulation/`, pure unit tests, worker integration tests. 45 ч.

| ID | Что конкретно сделать | Выход / приемка | Дни / гейт |
|---|---|---|---|
| SIM-01 | Dataclasses state/profile, pure functions, внешняя температура, evaporation, clamp, deterministic RNG. | Одинаковые input/seed → одинаковые значения; тесты на границы. | D1–2 / CP1 |
| SIM-02 | AUTO hysteresis, MANUAL desired state, fail-safe, enum решений и причин; согласовать BE. | Табличные тесты на min/target/max, unavailable, no planting. | D1–2 / CP1 |
| SIM-03 | Worker repository, state lock, tick transaction, read states, persistence, pending step. | t0→t1 ровно 5 мин, exception→rollback, no overlap. | D2–3 / CP1 |
| SIM-04 | Create/close equipment_runs, consume_water, energy movements, actual-water effects; partial depletion. | E05/E06/E08/E09, один run, точный расчет ресурсов. | D3–4 / CP2 |
| SIM-05 | NORMAL/DRY/HOT/OFFLINE, one-shot scenario, status sensors, alerts dedupe/resolve. | E04/E10; offline нет readings, normal recovery. | D4–5 / CP2 |
| SIM-06 | Worker CLI loop, real-time heartbeat even paused, logging, graceful SIGTERM, retry/backoff. | compose worker restart не сбрасывает модель, heartbeat в паузе, DB errors видны. | D4–5 / CP2 |
| SIM-07 | Golden demo replay, контрольные сценарии, поддержка отдельной нагрузочной генерации. | Demo A сухо → насос → target → OFF; B вентилятор; deterministic reset. | D5–6 / CP3 |
| SIM-08 | Интеграционные тесты на PostgreSQL, fault injection, review, описание формул/ограничений. | Regression pass, documented model, код не зависит от FastAPI. | D6–7 / CP3 |

**Не делать:** реальные датчики, MQTT, сложные климатические уравнения, случайный отказ без воспроизводимости. Не хранить второй источник истины о running status. DB отвечает за ledger; используйте вызовы согласованных routines, а не прямой UPDATE balance.

**На защите:** объяснить гистерезис, dt, влияние воды на влажность, partial расход, state machine, транзакцию и deterministic replay. Показать Python unit tests.

## Персональная приемка на контрольных точках

### CP1 — Вс 13.12
- [ ] SIM-01/02: модель температуры/влажности, воспроизводимый RNG, правила гистерезиса, unit-тесты порогов и безопасности.
- [ ] SIM-03: один настоящий атомарный tick +5 модельных минут, запись показаний работающих датчиков, общий lock `simulation_state`; пауза не меняет модельное время самопроизвольно.
- [ ] SIM-04: подключение ledger/оборудования начато; интерфейс вызова согласован. Автополив целиком принимается на CP2, не подменять его фиктивными статусами.
- [ ] Доказательство: pytest + SQL/GET history до и после шага; один worker, не дублирует запись.

### CP2 — Вт 15.12
- [ ] SIM-03/04: атомарный tick, насос и вентилятор по порогам, учет воды/энергии и журнала запусков; AUTO выключается при target, MANUAL подчиняется safety.
- [ ] SIM-05: четыре сценария, отказ датчика, fail-safe, дедупликация активных alerts, восстановление после normal, нехватка воды.
- [ ] SIM-06: loop/heartbeat, pause/run, один worker; restart сохраняет модельное состояние; не создавать дублирующиеся тики.
- [ ] SIM-07: детерминированный демонстрационный сценарий; одинаковый seed и команды дают одинаковый результат. Тесты E04–E10, в том числе rollback.

### CP3 — Чт 17.12
- [ ] SIM-07/08: финальные pytest, детерминированный replay, dry/hot/offline, safety, частичный расход, restart, отсутствие дублей; лог и описание модели.
- [ ] Подготовить воспроизводимый сценарий показа на чистом seed, включая паузу и восстановление после отказа.

На каждом гейте: merged PR + SHA main, команда проверки и фактический вывод тестов, список блокеров. См. `../04_checkpoints.md`. P1 не брать. После CP2 только исправления, доказательства, регрессия и сдача.
