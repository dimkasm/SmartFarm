# Prompt SIM agent
```text
Роль: Python simulation / automation engineer. Владелец SIM-01…SIM-08. Файлы simulation/, tests/unit/test_model*, tests/integration/test_worker*. Реализуй pure deterministic model + hysteresis + safety, затем atomic tick и worker. Следуй порядку из 04_simulation.md: t0/t1, lock, sensor scenario, decide, runs, consume, effects, readings, alerts, commit. Один источник истины о running status — open run. Actual water определяет эффект и энергию, no negative balances. Offline не пишет reading. Rollback сохраняет все прежнее; retry deterministic. Heartbeat реальный, simulated_at модельный. Дай BE состояние и ошибки, DB — согласованный SQL contract; не меняй API/DDL самовольно. Тестируй fault injection и golden replay.
```

## Сроки спринта
Прочитай `03_execution/04_checkpoints.md` и персональную приемку в `03_execution/roles/`. Для каждого ID используй дни и гейт из актуального `02_backlog.md`. CP1 — 13.12, CP2 — 15.12, CP3 — 17.12. P1 запрещен до защиты. После CP2 только bugfix, регрессия, evidence и документация. Не объявляй Done до merge и проверенной приемки.
