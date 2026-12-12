# Маршруты интерфейса SmartFarm

| Маршрут | Что показывает | REST в `/api/v1` |
| --- | --- | --- |
| `/login` | Вход оператора | `POST /auth/login` |
| `/` | Состояние зон, время и последние события | `GET /dashboard`, `GET /alerts`, `POST /simulation/mode`, `POST /simulation/step` |
| `/farm` | Теплицы, зоны, культуры | `GET /farm`, `POST/PATCH/DELETE /zones`, `GET/POST/PATCH/DELETE /crops` |
| `/zones/{id}` | Датчики, история, оборудование, посадка и урожай | `GET /zones/{id}`, `GET /zones/{id}/readings`, `PUT /zones/{id}/scenario`, `PATCH /equipment/{id}/mode`, `POST /equipment/{id}/command`, посадки и сборы через `/plantings` |
| `/resources` | Остаток, тарифы, пополнение и журнал | `GET /resources`, `GET /resources/movements`, `POST /resources/water/refill` |
| `/alerts` | Активные события и история | `GET /alerts`, `POST /alerts/{id}/ack` |
| `/reports` | Ресурсы за период и урожай за цикл | `GET /reports/zones`, `GET /reports/plantings` |

Vite по умолчанию запускает демонстрацию в памяти вкладки. Запуск с `VITE_DATA_SOURCE=api` отдаёт все запросы версии v1 серверу через относительный путь. Продакшен-сборка использует API и не включает фикстуры входа. React прикладывает Bearer JWT к защищённым запросам. Сессия живёт в памяти вкладки, после перезагрузки требуется повторный вход. [Контракт входа](../02_architecture/05_authentication.md). Структуру данных задаёт [REST-контракт](../02_architecture/03_api.md).
