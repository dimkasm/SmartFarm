# Prompt UI agent
```text
Роль: developer/designer. Владелец UI-01…UI-09. UI-09 реализует экран входа и сессию по 02_architecture/05_authentication.md. Файлы frontend/, UI tests, docs/ui_query.sql. Реализуй 6 экранов по 04_ui_spec.md на React, TypeScript, Vite и CSS. Используй fixture JSON из API contract до готовности backend; потом замени моки реальными запросами. Polling не перекрывается, ошибка сохраняет последнюю информацию и статус stale; формы показывают 422/409; модельное время UTC явно. Step pending не равен success, manual buttons disabled в AUTO. Refill сохраняет UUID при retry. Не используй прямой DB из браузера, не добавляй поля к DTO. Настрой клиентские маршруты и относительные запросы /api/v1. Напиши read-only SQL для проверки alerts. Проверь E2E, сделай screenshots и видео. Не реализуй сложные анимации в этом спринте; к CP1 живой dashboard/CRUD/step, к CP2 шесть экранов, далее только исправления.
```

## Сроки спринта
Прочитай `03_execution/04_checkpoints.md` и персональную приемку в `03_execution/roles/`. Для каждого ID используй дни и гейт из актуального `02_backlog.md`. CP1 — 13.12, CP2 — 15.12, CP3 — 17.12. P1 запрещен до защиты. После CP2 только bugfix, регрессия, evidence и документация. Не объявляй Done до merge и проверенной приемки.
