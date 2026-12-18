# 02. PostgreSQL: спецификация схемы и SQL

Схема применяется миграциями из `sql/migrations/`. [ER-диаграмма](../docs/er.svg) отражает 15 предметных таблиц. PK — bigint GENERATED ALWAYS AS IDENTITY, если не указано иное; FK — NOT NULL, если не указан `?`; TIMESTAMPTZ — UTC. Все физические величины NUMERIC(14,4), деньги NUMERIC(16,4), округлять согласованно до 4 знаков. Текстовые enum — CHECK. NOT NULL по умолчанию, исключения `?`.

## Словарь данных
| Таблица | Поля (помимо id) | Ограничения/смысл |
|---|---|---|
| farms | name TEXT, water_price_per_l NUMERIC, energy_price_per_kwh NUMERIC | Уникальное название по `btrim(name)` с ICU-сравнением без учёта регистра. Тарифы ≥ 0, значения по умолчанию 0.1 и 5. |
| greenhouses | farm_id FK farms, name TEXT, area_m2? NUMERIC, layout_version INT | UNIQUE(farm_id,name). Площадь отделена от суммы площадей зон. Версия растёт при записи плана или зоны. |
| zones | greenhouse_id FK greenhouses, name TEXT, area_m2 NUMERIC | >0; UNIQUE(greenhouse_id,name) |
| crops | name TEXT, crop_type TEXT, growth_days INT, yield_kg_m2 NUMERIC, moisture_min/target/max NUMERIC, temp_min/target/max NUMERIC | UNIQUE(name); days/yield >0; 0<=moisture_min<target<max<=100; temp_min<target<max |
| plantings | zone_id FK zones, crop_id FK crops, quantity INT, planted_at, expected_at, finished_at?, status TEXT, expected_kg, area_m2_snapshot, moisture_min/target/max, temp_min/target/max | ACTIVE/FINISHED; quantity>0; expected_kg>0; snapshot культуры и площади неизменяем; finish>=planted; дата и статус согласованы |
| zone_state | zone_id PK/FK zones, temperature_c, moisture_pct, scenario TEXT, scenario_applied TEXT | moisture 0..100; NORMAL/DRY/HOT/SENSOR_OFFLINE для обоих полей; scenario_applied initial NORMAL; хранится физическое состояние, не измерение |
| sensors | zone_id FK zones, kind TEXT, status TEXT | TEMP/MOISTURE; ONLINE/OFFLINE; UNIQUE(zone_id,kind) |
| sensor_readings | sensor_id FK sensors, planting_id? FK plantings, measured_at, value | UNIQUE(sensor_id,measured_at); snapshot принадлежности посадке, если есть; проверка диапазона по kind при записи |
| equipment | zone_id FK zones, kind TEXT, mode TEXT, manual_requested BOOLEAN, power_kw, flow_l_min | PUMP/FAN, AUTO/MANUAL; UNIQUE(zone_id,kind); power>=0; PUMP flow>0, FAN flow=0; AUTO -> manual_requested=false |
| equipment_runs | equipment_id FK equipment, planting_id FK plantings, mode TEXT, started_at, ended_at?, start_reason TEXT, end_reason? TEXT | открытый запуск ended_at IS NULL; ended>=started; mode AUTO/MANUAL; завершенная посадка не может иметь открытых запусков (операция finish) |
| resource_balances | farm_id PK/FK farms, water_l NUMERIC | >=0; исходный баланс 0 до seed REFILL |
| resource_movements | farm_id FK farms, run_id? FK equipment_runs, kind TEXT, direction TEXT, quantity, unit_price, occurred_at, operation_key TEXT UNIQUE | WATER_L/ENERGY_KWH; REFILL/USE; quantity>0; unit_price>=0; REFILL только WATER_L, run_id null; USE run_id NOT NULL; energy только USE; стоимость quantity*unit_price; связь зоны/посадки через run |
| alerts | farm_id FK farms, zone_id? FK zones, code TEXT, severity TEXT, status TEXT, opened_at, acknowledged_at?, resolved_at? | WATER_EMPTY (zone null), SENSOR_OFFLINE_MOISTURE, SENSOR_OFFLINE_TEMP, LOW_MOISTURE, HIGH_TEMP (zone not null); WARNING/CRITICAL; OPEN/ACKNOWLEDGED/RESOLVED; согласованность времен и статусов |
| harvests | planting_id FK plantings, harvested_at, total_kg, waste_kg | total>0; 0<=waste<=total; годная масса вычисляется total-waste |
| simulation_state | farm_id PK/FK farms, simulated_at, mode TEXT, pending_step BOOLEAN, seed BIGINT, tick_no BIGINT, heartbeat_at? | RUNNING/PAUSED; pending только PAUSED; tick_no>=0; heartbeat_at реальное UTC, остальные даты модели |

Здесь имена вида moisture_min/target/max означают три поля `moisture_min`, `moisture_target`, `moisture_max` и аналогично для температуры. В seed датчики и устройства создаются автоматически триггером новой зоны в той же транзакции; значения по умолчанию: pump power=0.3 kW, flow=1 л/мин, fan power=0.5 kW; initial zone state temp=24, moisture=65. Пороговые значения условные.

## ER (Mermaid, открыть в GitHub)
```mermaid
erDiagram
    FARMS ||--o{ GREENHOUSES : contains
    GREENHOUSES ||--o{ ZONES : contains
    ZONES ||--|| ZONE_STATE : state
    ZONES ||--o{ PLANTINGS : grows
    CROPS ||--o{ PLANTINGS : defines
    ZONES ||--o{ SENSORS : contains
    SENSORS ||--o{ SENSOR_READINGS : measures
    PLANTINGS o|--o{ SENSOR_READINGS : context
    ZONES ||--o{ EQUIPMENT : contains
    EQUIPMENT ||--o{ EQUIPMENT_RUNS : runs
    PLANTINGS ||--o{ EQUIPMENT_RUNS : used_for
    FARMS ||--|| RESOURCE_BALANCES : holds
    FARMS ||--o{ RESOURCE_MOVEMENTS : records
    EQUIPMENT_RUNS o|--o{ RESOURCE_MOVEMENTS : consumes
    FARMS ||--o{ ALERTS : receives
    ZONES o|--o{ ALERTS : concerns
    PLANTINGS ||--o{ HARVESTS : produces
    FARMS ||--|| SIMULATION_STATE : controls
```
DB дополнительно экспортирует окончательную ER-диаграмму с полями/PK/FK в PNG или SVG для защиты. Нормализация: справочники отделены, one-to-many, неизменяемый снимок условий посадки и тарифов — осознанное историческое дублирование, а не случайная аномалия. Баланс — транзакционно поддерживаемый кэш журнала.

## Ограничения и индексы
```sql
CREATE UNIQUE INDEX uq_active_planting ON plantings(zone_id) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX uq_open_run ON equipment_runs(equipment_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX uq_active_zone_alert ON alerts(zone_id, code) WHERE zone_id IS NOT NULL AND status <> 'RESOLVED';
CREATE UNIQUE INDEX uq_active_farm_alert ON alerts(farm_id, code) WHERE zone_id IS NULL AND status <> 'RESOLVED';
CREATE INDEX ix_movements_farm_time ON resource_movements(farm_id, occurred_at);
CREATE INDEX ix_harvests_planting_time ON harvests(planting_id, harvested_at);
```
Действует `UNIQUE(sensor_id, measured_at)`. Отдельного `ix_readings_sensor_time` нет: см. [сравнение планов](../docs/evidence/explain.md). FK-индексы на frequently joined поля по EXPLAIN. Из 18 внешних ключей 3 имеют `ON DELETE CASCADE`: при удалении зоны удаляются её строки в `zone_state`, `sensors` и `equipment`. У остальных 15 действует `ON DELETE NO ACTION` по умолчанию. Все 18 — `NOT DEFERRABLE`. Удаление зоны с alerts/plantings/историей запрещено. Удаление crops с plantings запрещено. DB+BE обязаны подтвердить принадлежность всех связанных объектов одной ферме/зоне; простые FK не гарантируют cross-zone инварианты.

### Проверка NaN в NUMERIC

[Миграция 011](../sql/migrations/011_numeric_integrity.sql) устанавливает девять проверяемых ограничений `ck_<таблица>_no_nan`. На старой RC она сохраняет совпадающие ограничения из `007_numeric_nan.sql`. Для каждого поля ниже требуется `поле <> 'NaN'::numeric`. Поля в пределах одной таблицы соединены через `AND`.

| Таблица | Поля |
|---|---|
| farms | water_price_per_l, energy_price_per_kwh |
| greenhouses | area_m2, допускается NULL у прежнего плана |
| zones | area_m2 |
| crops | yield_kg_m2, temp_max |
| plantings | expected_kg, area_m2_snapshot, temp_max |
| equipment | power_kw, flow_l_min |
| resource_balances | water_l |
| resource_movements | quantity, unit_price |
| harvests | total_kg, waste_kg |

Типы, масштаб, ключи и связи не меняются. Проверку восстановленной копии выполняют с [preflight 011](../sql/checks/preflight_011.sql). Если обнаружен NaN, установка останавливается с `23514` и сохраняет исходные данные.

## Хранимые процедуры и функции
Все вызываются внутри транзакции после общего lock simulation_state (первый lock); сами не делают COMMIT.
- `CALL refill_water(p_farm_id bigint, p_quantity numeric, p_operation_key text, p_at timestamptz)`: требует конечное положительное количество, проверяет существующий ключ и payload (farm, quantity, kind, direction; timestamp повторного HTTP-запроса игнорировать), записывает REFILL. Повтор идентичного ключа — no-op; другое содержимое — бизнес-конфликт. API затем читает баланс и movement по ключу.
- `consume_water(p_farm_id bigint, p_run_id bigint, p_requested numeric, p_key text, p_at timestamptz) RETURNS numeric`: отклоняет NULL, NaN, бесконечности и неположительные аргументы с `23514` до поиска по ключу и вычисления `LEAST`. Проверяет принадлежность запуска ферме и насосу; возвращает фактически списанный объем min(остаток, запрос). При 0 не пишет movement; при повторе идентичного ключа возвращает ранее списанный объем; детерминированный ключ тика включает farm/tick/run/kind. Вызывает INSERT WATER_L/USE с тарифом фермы. Worker использует возвращенный объем для модели.
- `CALL finish_planting(p_planting_id bigint, p_at timestamptz)`: проверяет `ACTIVE` и завершает посадку (`FINISHED`, `finished_at = p_at`), в том числе без сборов. API читает результат. По [контракту тика](../specs/001-smartfarm-mvp/contracts/tick.md) завершение относится к активной посадке. В [миграции 005](../sql/migrations/005_planting_finish.sql) действия разделены так:
  - **По посадке** закрываются только открытые запуски (`planting_id = p_planting_id AND ended_at IS NULL`): `ended_at = p_at`, `end_reason = 'PLANTING_FINISHED'`. Запуски других посадок, уже закрытые запуски, показания и сборы не меняются.
  - **По зоне этой посадки** сбрасываются ручные запросы оборудования (`manual_requested = false`); незакрытые события `LOW_MOISTURE` и `HIGH_TEMP` получают `RESOLVED` и `resolved_at = p_at`. Другие коды событий процедура не меняет.
- Триггер `trg_apply_resource_movement` BEFORE INSERT: для WATER_L блокирует resource_balances соответствующей фермы, увеличивает/уменьшает остаток; при попытке перерасхода вызывает исключение. Для ENERGY_KWH не меняет баланс. Порядок блокировок: simulation_state → balance. REFILL/USE insert — единственный путь изменения баланса (кроме создания нулевого баланса). Повторные ключи проверять до INSERT; НЕ использовать INSERT ON CONFLICT DO NOTHING с BEFORE-триггером, иначе можно ошибочно изменить баланс без записи движения.
- Триггер запрета UPDATE/DELETE ресурсных движений (кроме полного reset тестовой БД через TRUNCATE/recreate). Движения — immutable ledger.
- `harvest_guard` до INSERT проверяет, что посадка активна и время сбора не раньше посадки. `reading_guard` до INSERT или UPDATE проверяет диапазон показания и, если указан `planting_id`, совпадение зоны с датчиком. Активность посадки на момент измерения этот триггер не проверяет.

## Представления, запросы и отчетность
- `v_latest_readings`: latest value/time по сенсору, включая датчики без показаний (LEFT JOIN LATERAL либо DISTINCT ON + LEFT JOIN).
- `v_planting_harvest`: сумма total, waste, good; expected_kg; yield_kg_m2=good_kg/area_m2_snapshot; completion_pct=100*good_kg/expected_kg. Группировка по посадке; не суммировать plan несколько раз.
- `v_zone_overview`: поля `zones`, `greenhouse_name`, `farm_id`, `scenario` и `active_planting_id` (NULL, если зона свободна). Показаний и устройств здесь нет.
- `v_equipment`: поля оборудования, `run_id` открытого запуска и `is_on` (есть открытый запуск). [API](../app/api/monitoring.py) собирает обзор зоны в одном снимке `REPEATABLE READ READ ONLY`: дополняет `v_zone_overview` активной посадкой с названием культуры, показаниями из `v_latest_readings`, оборудованием из `v_equipment` и числом незакрытых событий зоны.
- Отчет за `[from,to)` по зонам: WATER USE, ENERGY USE, cost = sum(quantity*unit_price) **только USE**, фактические сборы (по harvested_at), доля измерений за пределами snapshot норм (для измерений с planting_id, считать только TEMP/MOISTURE; отсутствие -> null). Runtime: пересечение интервала запуска с [from,to), незакрытый запуск ограничить simulated_at. Доля показаний, а не доля времени. Отдельный planting summary по посадкам, которые пересекают период: полная масса за цикл, полный план и yield, явно помечено «за весь цикл». Предагрегировать каждую факт-таблицу отдельно, затем JOIN (иначе fan-out).
- SQL-демо: CRUD; WHERE + JOIN 3+ таблиц (zones→greenhouses→farms→plantings); nested SELECT (зоны с расходом выше среднего по зонам); JOIN (harvests→plantings→crops); GROUP BY (потребление); trigger (баланс изменился при INSERT); procedure (refill/finish); оконная функция AVG(value) OVER(PARTITION BY sensor_id ORDER BY measured_at ROWS BETWEEN 11 PRECEDING AND CURRENT ROW); EXPLAIN (ANALYZE, BUFFERS) на истории до/после выбранного индекса.

## Seed и восстановление
Seed одной фермы: 2 теплицы, зоны A/B/C/D, площади 50/50/40/40 м², crops Tomato/Cucumber/Lettuce с условными профилями (Tomato moisture 55/65/75, temp 20/25/28, 90 дней, 3 кг/м²; Cucumber 60/72/85, temp 21/26/30, 60 дней, 4; Lettuce 50/65/80, temp 15/20/24, 35 дней, 2). A=Tomato, B=Cucumber, C=Lettuce, D свободна. Seed при времени 2026-01-01T08:00:00Z, tick=0 PAUSED. Вода 180 через REFILL; цены 0.1 ₽/л, 5 ₽/кВт·ч; initial zone states A=26°C/35%, B=32°C/70%, C=20°C/65%, D=24°C/65%. Измерения на t0. Явно документировать reset; генератор нагрузочной истории не смешивать с golden demo. Все параметры синтетические.

Миграция `009_farms.sql` задаёт начальные значения тарифов и модельного времени. Миграция 012 заменяет индекс 009 на `uq_farm_name` с ICU-коллацией `und-u-ks-level2`. Установка требует PostgreSQL 16 с ICU. Новая ферма создаётся вместе с собственной строкой `simulation_state` на паузе и `resource_balances` с 0 л. Существующие связи и записи сохраняются. ID теплиц и зон глобальны, названия теплиц уникальны в пределах фермы. В отчётах незакрытые запуски ограничиваются часами своей фермы.
