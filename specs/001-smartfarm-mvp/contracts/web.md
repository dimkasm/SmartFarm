# Контракт браузера и FastAPI

[REST v1](../../../02_architecture/03_api.md) задаёт точные request/response DTO, коды и примеры JSON. Этот файл связывает API с экранами и проверками. При реализации OpenAPI публикуется на `/openapi.json` и в Swagger на `/docs`.

| Экран | Основные операции с префиксом `/api/v1` | Сценарий |
| --- | --- | --- |
| `/login` | POST auth/login. Запросы данных и операций требуют Bearer JWT. GET health доступен без входа | E14/E15 |
| `/` | GET dashboard и simulation, POST simulation/mode и simulation/step | US1, E03/E04 |
| `/farms` | GET farms, POST farms, PATCH farms/{id} | US4 |
| `/farms/{id}` | GET farms, GET dashboard?farm=<id>, PATCH farms/{id} | US4 |
| `/farm` | GET farms, POST greenhouses, CRUD zones и crops | US2, US4, E01/E02 |
| `/greenhouses/{id}` | GET farms, GET dashboard, PUT greenhouses/{id}, команды оборудования | US2, US4 |
| `/zones/{id}` | GET зоны и её readings, PUT scenario, команды и режим equipment. Посадки, harvests и finish | US1 E03–E07, US2 E11 |
| `/resources` | GET resources и movements, POST resources/water/refill | US3, E08/E09 |
| `/alerts` | GET alerts, POST alerts/{id}/ack | US3, E10 |
| `/reports` | GET reports/zones и reports/plantings | US3, E12 |
| `/profile`, `/appearance` | Имя из активной сессии, выход, локальные настройки браузера | FR-012, FR-016 |

JWT, исключения и обработка 401 описаны в [контракте входа](../../../02_architecture/05_authentication.md).

## Наблюдаемое поведение

- Параметр `farm=<id>` определяет рабочий контекст теплиц, зон, посадок, ресурсов, событий и симуляции. `farm=all` доступен для общего dashboard и чтения событий. Остальные предметные операции выполняются в одной ферме. Если параметры отсутствуют, действует первая ферма по ID. Несуществующая ферма или объект другой фермы возвращают 404 при запросе конкретной записи.
- POST step возвращает 202 с `pending_step=true`. Новый тик виден по `tick_no` и модельному времени из API. Следующий step до обработки или start при pending дают 409.
- API возвращает числа как JSON number, даты в ISO UTC, DELETE как 204 без тела. Ошибка имеет форму `error.code/message/details`. Проверять 404, 409, 422, отсутствие SQL stack trace. `/health` возвращает 503 при недоступной БД.
- История за период отсортирована по возрастанию времени, при более чем 10 000 точек возвращает 422 RANGE_TOO_LARGE. Нет показания → null. Старше 10 модельных минут, OFFLINE или отсутствие данных → stale. Живость worker определяется heartbeat в пределах 10 реальных секунд.
- UI показывает loading, empty, stale и ошибки, сохраняет значения форм. Опрос каждые 2 секунды не перекрывается, устаревшие ответы игнорируются. Шаг pending показан отдельно от результата. В MANUAL доступны команды, в AUTO ручные кнопки недоступны.
- UUID пополнения создаётся один раз на отправку и сохраняется до подтверждения или явного начала новой операции. Повтор возвращает исходные `movement_id` и `quantity_l` с актуальным `water_l`. Другой объём с тем же ключом даёт 409 IDEMPOTENCY_CONFLICT.
- FastAPI отдаёт SPA и для прямых переходов на список ферм, план теплицы, профиль и оформление. Неизвестный `/api/v1/*` после входа и отсутствующий asset возвращают 404. Swagger и OpenAPI обслуживаются отдельно.

[UI-спецификация](../../../01_product/04_ui_spec.md) · [Тест-план](../../../04_quality/01_test_plan.md)
