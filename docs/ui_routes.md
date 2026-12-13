# Маршруты интерфейса SmartFarm

| Маршрут | Что показывает | REST в `/api/v1` |
| --- | --- | --- |
| `/login` | Вход оператора | `POST /auth/login` |
| `/` | Обзор, схема теплиц, симуляция и очередь событий | `GET /dashboard`, `GET /alerts`, `POST /simulation/mode`, `POST /simulation/step` |
| `/farm` | Поиск по теплицам и зонам, фильтры, справочник культур | `GET /farm`, `POST/PATCH/DELETE /zones`, `GET/POST/PATCH/DELETE /crops` |
| `/greenhouses/{id}` | Интерактивный план теплицы, зоны, культуры и срок выращивания | `GET /farm`, `GET /dashboard`, команды через `/equipment` |
| `/profile` | Профиль оператора, настройки оформления и выход | Данные активной сессии |
| `/appearance` | Светлая, тёмная и системная темы, 10 пробных палитр | Локальные настройки браузера |
| `/zones/{id}` | Датчики, история, оборудование, посадка и урожай | `GET /zones/{id}`, `GET /zones/{id}/readings`, `PUT /zones/{id}/scenario`, `PATCH /equipment/{id}/mode`, `POST /equipment/{id}/command`, посадки и сборы через `/plantings` |
| `/resources` | Остаток, тарифы, пополнение и журнал | `GET /resources`, `GET /resources/movements`, `POST /resources/water/refill` |
| `/alerts` | Активные события и история | `GET /alerts`, `POST /alerts/{id}/ack` |
| `/reports` | Ресурсы за период и урожай за цикл | `GET /reports/zones`, `GET /reports/plantings` |

На плане теплицы параметры `bed` и `layer` запоминают выбранную зону и слой. Расположение грядок условное.

Для запуска демонстрации выполните `VITE_DATA_SOURCE=demo npm --prefix frontend run dev -- --host 127.0.0.1`. Учётные данные показаны на экране входа. На демо доступны 2 фермы и 20 теплиц. Для рабочего API используется одна ферма. [Требования к API нескольких ферм](multifarm-api.md).

Запуск с `VITE_DATA_SOURCE=api` отдаёт все запросы версии v1 серверу через относительный путь. Продакшен-сборка использует API и не включает фикстуры входа. React прикладывает Bearer JWT к защищённым запросам. Сессия живёт в памяти вкладки, после перезагрузки требуется повторный вход. [Контракт входа](../02_architecture/05_authentication.md). Структуру данных задаёт [REST-контракт](../02_architecture/03_api.md).
