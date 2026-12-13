# UI · React, дизайн и браузерные проверки

Веди интерфейс оператора, REST-клиент, клиентскую сессию и визуальные материалы. Начни с входа, навигации и отчётов на трёх ширинах. Пока общий стенд собирается, разбирай UI на тестовых REST-ответах. Живую приёмку проведи после передачи стенда от BE.

Прочитай [маршруты UI](../ui_routes.md), [Web-контракт](../../specs/001-smartfarm-mvp/contracts/web.md), [дизайн-систему](../../.interface-design/system.md) и [браузерную приёмку](../../tests/e2e/acceptance.md). Твоя зона — `frontend/**`, `.interface-design/`, `docs/ui_routes.md`, `docs/ui_query.sql`, `docs/screenshots/`, `tests/e2e/acceptance.md` и UI-доказательства US2/US3. SQL-сверку выполняй в режиме чтения.

## Твои задачи

| Backlog / Spec Kit | Куда смотреть и что сделать | Что считать результатом |
| --- | --- | --- |
| UI-01 · T003 | [fixtures.ts](../../frontend/src/api/fixtures.ts), [types.ts](../../frontend/src/api/types.ts), [маршруты UI](../ui_routes.md) | Фикстуры соответствуют контракту. Можно отдельно проверить loading, empty, offline и ошибку |
| UI-02 · T005 | [App.tsx](../../frontend/src/App.tsx), [styles.css](../../frontend/src/styles.css), [Vite](../../frontend/vite.config.ts), [дизайн-система](../../.interface-design/system.md) | Прямые ссылки и навигация работают. У элементов виден фокус. На ширинах 375, 768 и 1280 px страницу не раздвигает, таблицы прокручиваются внутри |
| UI-03 · T029, T032 | [Farm.tsx](../../frontend/src/pages/Farm.tsx), [PlantingForm](../../frontend/src/components/PlantingForm.tsx), [Zone.tsx](../../frontend/src/pages/Zone.tsx), [US2](../evidence/us2.md) | E01/E02. Создание и удаление чистой зоны, редактирование культур, посадка в свободной зоне и изменение количества. При ошибке введённые данные остаются |
| UI-04 · T019, T023 | [Dashboard.tsx](../../frontend/src/pages/Dashboard.tsx), [Zone.tsx](../../frontend/src/pages/Zone.tsx), [EquipmentControls.tsx](../../frontend/src/components/EquipmentControls.tsx), [hooks.ts](../../frontend/src/api/hooks.ts) | E03/E04/E07. Опрос не накладывается, шаг pending до обновления, видны stale/empty, ручные кнопки соответствуют режиму |
| UI-05 · T039, T041 | [Resources.tsx](../../frontend/src/pages/Resources.tsx), [Alerts.tsx](../../frontend/src/pages/Alerts.tsx), [US3](../evidence/us3.md) | E08/E10. Фильтры меняют выборку. Retry повторяет UUID. Подтверждение пишет новый статус, активное событие остаётся в журнале |
| UI-06 · T031, T032 | [HarvestPanel.tsx](../../frontend/src/components/HarvestPanel.tsx), [Zone.tsx](../../frontend/src/pages/Zone.tsx) | E11. Сборы 12/2 и 4/1 показывают 13 кг годного. После завершения доступна история, зона свободна |
| UI-07 · T040, T041 | [Reports.tsx](../../frontend/src/pages/Reports.tsx), [PeriodFilter.tsx](../../frontend/src/components/PeriodFilter.tsx), [ui_query.sql](../ui_query.sql) | E12. Контрольные числа совпадают с SQL/API. Фильтры периода и зоны работают. Итоги периода и урожай за цикл визуально разделены. Часы в интерфейсе московские |
| UI-08 · T048 | [Playwright](../../frontend/tests/smartfarm.spec.ts), [живые тесты](../../frontend/tests/smartfarm.live.ts), [протокол](../../tests/e2e/acceptance.md), [скриншоты](../screenshots/) | Обновлены скриншоты и протокол. Для T049 передан скринкаст с фактическим входом, шагом и отчётом без записи ввода пароля |
| UI-09 · T052, поддержка T053 | [Login.tsx](../../frontend/src/pages/Login.tsx), [client.ts](../../frontend/src/api/client.ts), [session.ts](../../frontend/src/api/session.ts), [рисунок](../../frontend/src/assets/greenhouse-drawing.svg) | E14/E15 вместе с BE. Bearer отправляется защищённым маршрутам. При 401, истечении, выходе или перезагрузке защищённые данные очищаются. Ссылка после входа восстанавливается |

## Проверки и передача

```sh
npm --prefix frontend ci
npm --prefix frontend run lint
npm --prefix frontend run build
npm --prefix frontend run test:e2e
npm --prefix frontend run test:e2e:live
```

Контрактный Playwright поднимает Vite на 5191. Если коллега запускает его на том же компьютере, дайте одному прогону закончиться. Для live укажи `SMARTFARM_E2E_URL` и учётные данные локального оператора через окружение. `SMARTFARM_E2E_ALLOW_MUTATIONS=1` включает сценарий шага только на новом изолированном стенде с чистым seed. Для локального Vite с нестандартным портом backend укажи `VITE_API_TARGET`.

Передай BE результаты E14/E15 и живого прогона, скриншоты и скринкаст. Если API и UI расходятся, отправь маршрут, статус, минимальный обезличенный JSON и ожидаемое поведение. При сверке E12 ссылайся на контрольные числа DB.

## Промпт для Codex

```text
Ты отвечаешь за React и браузерную приёмку SmartFarm. Прочитай docs/team/README.md, этот документ, docs/ui_routes.md, .interface-design/system.md, specs/001-smartfarm-mvp/contracts/web.md и tests/e2e/acceptance.md. Текущий ID: [вставь ID или начни с T048]. Проверь git status и SHA. Найди фактические компоненты, REST-клиент и существующие Playwright-сценарии. Воспроизведи изменение перед правкой.

Работай в frontend/** и перечисленных UI-документах. Сохраняй работу с /api/v1, JWT только в памяти вкладки, отмену защищённых запросов при выходе, UUID при retry и московское представление времени. Проверяй адаптивность, фокус, ошибки форм, stale и empty. Используй контрактные ответы для разработки, живой стенд с FastAPI/PostgreSQL для приёмки. Не меняй DTO в одностороннем порядке. При расхождении оставь BE воспроизведение.

В конце дай ID, SHA, команды, фактические результаты браузерных проверок и скриншоты. Для T049 передай BE скринкаст и список сценариев. Пароли, сырые JWT и заголовки Authorization в артефакты не включай.
```
