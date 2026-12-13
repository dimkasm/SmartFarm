# История датчиков и EXPLAIN

13.12.2026. Отдельная PostgreSQL 16, 50 008 показаний, из них восемь из seed. Запрос выбирал 288 показаний датчика 1 за сутки. Перед замерами выполнен `VACUUM ANALYZE sensor_readings`.

| Индекс | План | Буферы | Время выполнения |
| --- | --- | --- | --- |
| Исходный UNIQUE `(sensor_id, measured_at)` | Bitmap Index Scan → Bitmap Heap Scan → Sort | 26 hit | 0,133 мс |
| Пробный `(sensor_id, measured_at) INCLUDE (value)` | Index Only Scan, 0 обращений к heap | 1 hit, 5 read | 0,067 мс |

Пробный индекс измерен внутри транзакции с откатом. Миграции используют уникальный индекс. Дополнительный индекс был бы ещё одной записью на каждый тик, а наблюдаемая разница относится к одному локальному прогону.

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT measured_at, value FROM sensor_readings
WHERE sensor_id = 1
  AND measured_at >= '2026-01-03T08:00:00Z' AND measured_at < '2026-01-04T08:00:00Z'
ORDER BY measured_at;
```
