# 03. REST API — контракт v1

Владелец BE. Префикс `/api/v1`. Числа передаются как JSON number, даты как ISO UTC, enum в UPPERCASE, имена в snake_case. Списки возвращают `{ "items": [...] }`. Создание возвращает 201, PATCH и синхронные команды возвращают 200, DELETE возвращает 204 без тела. FastAPI публикует актуальный OpenAPI на `/docs`.

Ошибки единообразны:
```json
{"error":{"code":"ZONE_OCCUPIED","message":"В зоне уже есть активная посадка","details":{}}}
```
404 NOT_FOUND; 422 VALIDATION_ERROR (включая Pydantic); 409 ZONE_OCCUPIED, HISTORY_EXISTS, MODE_CONFLICT, SENSOR_OFFLINE, WATER_EMPTY, STEP_PENDING, INVALID_STATE, DUPLICATE_NAME, IDEMPOTENCY_CONFLICT; 500 INTERNAL_ERROR без SQL stack trace. Сопоставлять SQLSTATE (unique/FK/check) с доменной ошибкой.

## Вход и защита запросов

Публичные REST-маршруты: `POST /auth/login` и `GET /health`. Остальные запросы требуют `Authorization: Bearer <access_token>`. Некорректный JWT или отсутствие заголовка дают `401 UNAUTHORIZED` до чтения или изменения предметных данных. [JWT, настройки и ответы входа](05_authentication.md)

## Контекст фермы

- `farm=<id>` применяется к каталогу, теплицам и зонам, посадкам и урожаю, оборудованию, симуляции, воде, событиям и отчётам. Без параметра действует ферма с минимальным ID. Для запроса конкретного объекта сервер проверяет его принадлежность ферме и возвращает 404 при несовпадении.
- `GET /dashboard?farm=all` возвращает общие зоны и число активных событий, `simulation=null`, `resources=null`, `farm_simulations` и `farm_alert_counts` по ID ферм. `GET /alerts?farm=all` возвращает общий журнал. Управление и отчёты принимают конкретную ферму.
- Маршруты `/farms` и `/crops` работают с общими справочниками. Фермы доступны одному оператору с действующей сессией.

## Ресурсы и формы
| Method + path | Body / query | Success |
|---|---|---|
| POST `/auth/login` | `{username,password}` | 200 `{access_token,token_type,expires_in}`; 401/422/429 при отказе |
| GET `/farms` | — | `{items:[Farm]}` по возрастанию ID |
| POST `/farms` | `{name}` | 201 Farm с пустым каталогом. При совпадении имени без учёта регистра 409 |
| PATCH `/farms/{id}` | `{name}` | Farm с прежними ID и теплицами, 404 для неизвестного ID |
| GET `/farm` | — | farm `{id,name,greenhouses:[Greenhouse]}` |
| POST `/greenhouses` | `{name,area_m2,zones:[{name,area_m2}]}` | 201 Greenhouse с созданными зонами |
| PUT `/greenhouses/{id}` | Те же поля + `layout_version`. Существующие зоны передаются с `id` | Greenhouse. Сохраняет план одной транзакцией |
| POST `/zones` | `{greenhouse_id,name,area_m2}` | Zone `{id,greenhouse_id,name,area_m2,active_planting_id}` |
| PATCH `/zones/{id}` | `{name?,area_m2?}` | Zone. Площадь можно обновить у зоны с историей. Действует ограничение общей площади теплицы |
| DELETE `/zones/{id}` | — | 204; только без истории |
| GET `/crops` | — | items Crop |
| POST `/crops` | Crop без id | Crop |
| PATCH `/crops/{id}` | subset Crop без id | Crop; существующие planting snapshots не меняются |
| DELETE `/crops/{id}` | — | 204; только неиспользуемые |
| GET `/plantings` | `zone_id?`, `status?` | items Planting |
| POST `/plantings` | `{zone_id,crop_id,quantity}` | Planting |
| PATCH `/plantings/{id}` | `{quantity}` | Planting, только ACTIVE |
| POST `/plantings/{id}/finish` | `{}` | Planting FINISHED |
| GET `/plantings/{id}/harvests` | — | items Harvest |
| POST `/plantings/{id}/harvests` | `{total_kg,waste_kg}` | Harvest `{id,planting_id,harvested_at,total_kg,waste_kg,good_kg}` |
| GET `/dashboard` | — | Dashboard (ниже) |
| GET `/zones/{id}` | — | ZoneOverview |
| GET `/zones/{id}/readings` | `from,to,kind?` | items `{sensor_id,kind,measured_at,value}`; ASC, limit max 10 000; если >10 000 — 422 RANGE_TOO_LARGE |
| GET `/simulation` | — | SimState |
| POST `/simulation/mode` | `{mode:"RUNNING"|"PAUSED"}` | SimState; RUNNING при pending -> 409 |
| POST `/simulation/step` | `{}` | 202 SimState с pending_step=true |
| PUT `/zones/{id}/scenario` | `{scenario:"NORMAL"|"DRY"|"HOT"|"SENSOR_OFFLINE"}` | `{zone_id,scenario}`; эффект на следующем тике |
| PATCH `/equipment/{id}/mode` | `{mode:"AUTO"|"MANUAL"}` | Equipment; при смене режима закрывает run |
| POST `/equipment/{id}/command` | `{command:"ON"|"OFF"}` | Equipment; только MANUAL, ON с safety check |
| GET `/resources` | — | `{water_l,water_price_per_l,energy_price_per_kwh}` |
| POST `/resources/water/refill` | `{quantity_l,operation_key}` (UUID) | `{water_l,movement_id,quantity_l}` 200. При retry возвращаются исходные movement_id и quantity_l, water_l — текущий |
| GET `/resources/movements` | `from,to,kind?,limit=100,offset=0` | items Movement, total; DESC |
| GET `/alerts` | `active_only=true,limit=100,offset=0,zone_id?,severity?`. Для событий всей фермы `zone_id=farm` | items Alert, total; newest first |
| POST `/alerts/{id}/ack` | `{}` | Alert (ACKNOWLEDGED; повтор ack идемпотентен) |
| GET `/reports/zones` | `from,to,zone_id?` | `{from,to,items:[ZoneReport],totals:ZoneReportTotals}` |
| GET `/reports/plantings` | `from,to,zone_id?` | items PlantingReport (whole-cycle metrics) |
| GET `/health` | — | `{status:"ok",db:true}`; 503 при недоступности БД |

### Границы отчётов

- `GET /reports/plantings` и автономное демо выбирают посадку по условию `planted_at < to AND (finished_at IS NULL OR finished_at > from)` с учётом фильтра зоны. Отчёт исключает посадки, завершённые ровно в `from` или начатые ровно в `to`. Показатели считаются **за весь цикл**.
- В `GET /reports/zones` время каждого показания, сбора и расхода проверяется отдельно: `from <= время < to`. Для длительности работы оборудования учитывается только пересечение с периодом: остановка ровно в `from` не добавляет минут.

## DTO (обязательные поля)
- Greenhouse: `id,name,area_m2,layout_version,zones`. Для прежних теплиц площадь может быть `null` до первого сохранения плана. В `zones` для каталога передаётся `has_history`. Сумма зон не превышает заданную площадь. Устаревший план возвращает 409 `LAYOUT_CHANGED`. При PATCH зоны и PUT плана новая площадь используется для будущих посадок. Действующие и завершённые посадки сохраняют `area_m2_snapshot` и `expected_kg`. Урожайность в отчёте рассчитывается по снимку площади.
- Crop: `id,name,crop_type,growth_days,yield_kg_m2,moisture_min,moisture_target,moisture_max,temp_min,temp_target,temp_max`.
- Planting: `id,zone_id,crop_id,crop_name,quantity,planted_at,expected_at,finished_at(nullable),status,expected_kg,area_m2_snapshot,moisture_min,moisture_target,moisture_max,temp_min,temp_target,temp_max`.
- Equipment: `id,zone_id,kind,mode,is_on,manual_requested,power_kw,flow_l_min`. is_on derived, not separate source of truth.
- SensorOverview: `id,kind,status,value(nullable),measured_at(nullable),is_stale` (offline or no data or measurement older than 10 model minutes).
- ZoneOverview: Zone fields + `greenhouse_name,scenario,planting` (Planting or null), `sensors:[SensorOverview],equipment:[Equipment],active_alert_count`.
- SimState: `simulated_at,mode,pending_step,tick_no,heartbeat_at(nullable),worker_alive` (heartbeat no older than 10 real seconds). Paused worker updates heartbeat independently without advancing time.
- Dashboard: `simulation:SimState,resources:{water_l,water_price_per_l,energy_price_per_kwh},zones:[ZoneOverview],active_alert_count`.
- Movement: `id,kind,direction,quantity,unit_price,occurred_at,run_id(nullable),zone_id(nullable),operation_key`.
- Alert: `id,farm_id,zone_id(nullable),code,severity,status,opened_at,acknowledged_at(nullable),resolved_at(nullable)`.
- ZoneReport: `zone_id,zone_name,water_l,energy_kwh,resource_cost,good_kg,waste_kg,pump_runtime_min,fan_runtime_min,readings_count,out_of_range_count,out_of_range_pct(nullable)`; totals same numerical fields excluding zone identity, percentage computed weighted by readings counts, not average percentages.
- PlantingReport: `planting_id,zone_id,crop_name,status,expected_kg,good_kg,waste_kg,yield_kg_m2,completion_pct,planted_at,finished_at(nullable)`.

### Пример POST /plantings
```json
{"zone_id":4,"crop_id":1,"quantity":20}
```
```json
{"id":4,"zone_id":4,"crop_id":1,"crop_name":"Томаты","quantity":20,"planted_at":"2026-01-01T08:00:00Z","expected_at":"2026-04-01T08:00:00Z","finished_at":null,"status":"ACTIVE","expected_kg":120,"area_m2_snapshot":40,"moisture_min":55,"moisture_target":65,"moisture_max":75,"temp_min":20,"temp_target":25,"temp_max":28}
```
### Пример GET /simulation (mock для UI)
```json
{"simulated_at":"2026-01-01T08:00:00Z","mode":"PAUSED","pending_step":false,"tick_no":0,"heartbeat_at":null,"worker_alive":false}
```
### Пример GET /resources/movements
```json
{"items":[{"id":1,"kind":"WATER_L","direction":"REFILL","quantity":180,"unit_price":0.1,"occurred_at":"2026-01-01T08:00:00Z","run_id":null,"zone_id":null,"operation_key":"seed-water"}],"total":1}
```

## Валидация и интеграция
- Название 1..100 символов после trim, quantity int >0, площадь >0; числа finite; from<to, даты UTC; waste<=total; диапазон истории до 10 000 точек (не молча обрезать). Ограничения DB дублируют критичные проверки.
- Все API mutations, влияющие на симуляцию, используют common lock на simulation_state; UI никогда напрямую не меняет таблицы. GET может выполняться параллельно.
- Моки: UI создает fixture JSON для каждого GET, включая empty/error/offline; BE публикует реальные examples с seed. Contract tests сверяют обязательные поля, enum, error shape, status codes.
- BE/DB/SIM согласуют SQL function signatures на D1; любые несовместимые изменения — отдельный PR, миграция и правка всех потребителей до merge.
