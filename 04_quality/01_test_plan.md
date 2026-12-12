# 01. Тест-план и критерии приемки

**График приемки:** CP1 (13.12) — E01–E03 полностью и одиночный step из E04; CP2 (15.12) — E01–E12 и E14–E15 полностью, feature freeze; CP3 (17.12) — E01–E15 на одном релизном SHA main после clean clone. D6 — предварительная полная регрессия. Критерии тестов не сокращаются. Протокол с фактическим выводом команд и PASS/FAIL — обязателен.

## Уровни
- Unit (pytest): чистые модель/правила, DTO, calculations; без PostgreSQL. SIM — owner model, BE — validation, DB — Python reference metrics, UI — JS smoke/ручные проверки.
- Integration: отдельная тестовая PostgreSQL, миграции, isolated seed per test, API TestClient; не SQLite (partial indexes, процедуры и trigger отличаются). Тесты конкурентности используют отдельные connections. Worker tick вызывается синхронно в тесте, без sleep; loop/heartbeat — отдельный smoke.
- E2E: Docker Compose + браузер, полный пользовательский сценарий. Автоматизировать критичный сценарий при возможности; все остальные воспроизводимы по чек-листу. Результат тестов записывать: ID / commit / дата / passed-failed / evidence / owner.

## Матрица E2E / интеграции
| ID | Сценарий | Шаги | Ожидаемый результат | Владелец |
|---|---|---|---|---|
| E01 | Структура и CRUD | PAUSED; добавить новую зону, изменить имя, удалить до первого тика; попытаться удалить A | 2 датчика/2 устройства при create, новая удалена, A=409; площадь <=0=422 | BE+UI |
| E02 | Культуры и посадки | создать/изменить/удалить неиспользуемую культуру; посадить D; повторить, изменить количество; попытаться удалить культуру посадки | CRUD OK; one active; 409; snapshots не меняются при update crop | DB+BE |
| E03 | Мониторинг | seed→Step; открыть A и историю; запросить пустой диапазон | latest t1; порядок ASC; пустой список; 2 вида датчиков | UI+BE |
| E04 | Виртуальное время | paused; step, повтор до обработки, затем running/pause; сценарий dry/hot | +5 min ровно; 409 pending; пауза стабильна; сценарии действуют на следующем тике | SIM+BE |
| E05 | AUTO полив | A seed=35%, AUTO, 180 л; 1 tick, продолжить до target | open run, расход 5 л (если flow=1); влажность растет; после target OFF, новый расход отсутствует пока >=min | SIM+DB |
| E06 | AUTO вентилятор | B seed 32°C, max=30; step | вентилятор ON, 0.5*5/60≈0.0417 кВт·ч; температура ниже контрольного состояния без вентиляции; OFF при target | SIM |
| E07 | MANUAL | mode MANUAL, ON дважды, step, OFF, AUTO, ON | один run; manual energy/water; OFF закрывает; AUTO command 409; safety действует | BE+SIM |
| E08 | Частичный расход и refill | fixture water=3 л (через seed ledger), demand=5; step, затем refill 50 с UUID дважды | списание 3, 0 balance, run закрыт через 3 мин, energy=0.015 кВт·ч при power=.3; 50 л после двух refill, одна movement | DB+SIM+BE |
| E09 | Rollback/concurrency | fault после ledger insert до commit; 2 конкурентных refill одинакового ключа; 2 create plantings в D | время/баланс/rows неизменны после fault; один refill; одна активная посадка | DB+SIM |
| E10 | Alert lifecycle | scenario offline, tick×2, ack, normal, tick; повтор offline | SENSOR_OFFLINE_MOISTURE одна активная запись; no moisture readings; насос OFF; ack не закрывает; recovery resolves; новый incident | SIM+UI |
| E11 | Урожай | A harvest 12/2, второй 4/1; некорректный waste; finish; попытка harvest после | good=13, waste=3; 422; FINISHED, зона свободна, run закрыт; 409 | BE+DB+UI |
| E12 | Аналитика | golden fixture ниже, выбрать диапазон/зону, пустой период | точные sums/weighted pct; нет fan-out, half-open range, null ratios | DB+UI |
| E13 | Развертывание | clean clone → compose up; health; прямой переход к зоне, вход и обновление; restart worker/db/backend; smoke | сервисы healthy, SPA открывает прямой маршрут, API отвечает JSON, состояние сохраняется, один worker без дублей | BE |
| E14 | Вход и защита API | Войти с неверным и верным паролем. Вызвать запрос чтения и изменяющий запрос без JWT, с неверной подписью, типом, алгоритмом, издателем или получателем. Повторить вход сверх лимита. | 401 без предметной операции, Bearer challenge при невалидном токене, правильные данные выдают JWT на 900 с, 429 с Retry-After, health доступен. Тело ошибки и логи не раскрывают пароль или токен. | BE+UI |
| E15 | Окончание сеанса | Открыть защищённый URL напрямую, войти, дождаться истечения JWT по реальному времени или использовать управляемые часы в тесте. Отдельно выйти и перезагрузить страницу. | После входа открыт исходный экран. Просроченный JWT получает 401, время симуляции на это не влияет. Выход и перезагрузка требуют повторного входа, предыдущие данные скрыты, просроченные команды не повторяются. | BE+UI |

## Golden fixture аналитики (E12)
Отдельная тестовая база, модельное время 10:30Z, диапазон [10:00,10:30), дата 2026-01-01. Зона A, planting snapshot area=50 м², expected=150 кг. Два запуска с интервалами pump 10:00–10:10 (10 мин), fan 10:05–10:15 (10 мин). Movements USE: WATER 5 и 5 л по 0.1 ₽/л; ENERGY 0.025 и 0.025 кВт·ч по 5 ₽, fan 0.0833 по 5 ₽. REFILL 100 л игнорируется в расходе. Все USE timestamps внутри окна; добавить movement ровно 10:30 — исключить. Сборы 12/2 и 4/1 внутри окна. Четыре valid readings с planting_id: 3 в норме, 1 вне нормы. Ожидается: вода 10 л, энергия 0.1333 кВт·ч, cost=1.6665 ₽ (после display rounding 1.67), good=13, waste=3, pump/fan runtime по 10 мин, out_of_range_pct=25%, yield=0.26 кг/м², completion=8.6667%. Для второй зоны без данных суммы=0, доля=null. Для weighted test добавить B с 1 valid reading вне нормы: totals=2/5=40%, а не (25+100)/2. Для whole-cycle fixture добавить 5 кг годного до окна: planting summary good=18, completion=12%, yield=.36, периодный good остается 13. Не добавлять лишние факты в fixture без корректировки expected. Проверять Decimal с точностью storage, не float exact.

## Дополнительные тесты
- Invalid SQL: negative water, duplicate active planting/run/alert, invalid enum, FK, invalid norm bounds, invalid harvest. Параметры SQL injection (`' OR 1=1 --`) воспринимаются как текст.
- Race: worker vs refill/finish/manual; все mutation lock state first, deadlock не воспроизводится в 20 тестовых итерациях (это проверка, не гарантия отсутствия deadlock).
- API: 404, 422, 409 body, no stacktrace; empty list; stale sensor; invalid time interval; >10k points explicit 422.
- Worker: deterministic reset, no data when paused, restart resumes tick, offline skips readings, failure rolls back, partial consumption; manual ON safety rejects after stale.
- UI: все формы с invalid values, сеть недоступна, polling error, no active planting, step pending, empty report; повторный refill UUID; desktop 1280×720 and 768px.
- Performance: 50k+ readings, EXPLAIN ANALYZE BUFFERS; время измерять на собственной машине, не делать недоказанных обещаний.

## Definition of Done
Код в main, tests run + фактический результат, API/schema docs актуальны, review другим человеком, нет TODO/моков в production P0. Для release все E01–E15 pass, отсутствие критических багов. Если тест не пройден, явно фиксировать в known issues и не выдавать за выполненный критерий.
