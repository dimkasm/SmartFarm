-- psql -X -v ON_ERROR_STOP=1 -f sql/checks/preflight_010.sql
-- Только 001–009, отдельное соединение с полным чтением. Любая строка ИЛИ ошибка = STOP.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public, pg_temp;
SET LOCAL row_security = off;
SELECT 'alerts.farm_id' AS invariant, a.id AS row_id, a.zone_id AS link_id,
       a.farm_id AS actual_id, g.farm_id AS expected_id
FROM alerts a LEFT JOIN zones z ON z.id = a.zone_id
LEFT JOIN greenhouses g ON g.id = z.greenhouse_id
WHERE a.zone_id IS NOT NULL AND a.farm_id IS DISTINCT FROM g.farm_id
UNION ALL
SELECT 'equipment_runs.zone_id', r.id, r.planting_id, e.zone_id, p.zone_id
FROM equipment_runs r LEFT JOIN equipment e ON e.id = r.equipment_id
LEFT JOIN plantings p ON p.id = r.planting_id
WHERE e.zone_id IS NULL OR e.zone_id IS DISTINCT FROM p.zone_id
UNION ALL
SELECT 'sensor_readings.zone_id', s.id, s.planting_id, d.zone_id, p.zone_id
FROM sensor_readings s LEFT JOIN sensors d ON d.id = s.sensor_id
LEFT JOIN plantings p ON p.id = s.planting_id
WHERE s.planting_id IS NOT NULL AND (d.zone_id IS NULL OR d.zone_id IS DISTINCT FROM p.zone_id)
UNION ALL
SELECT 'resource_movements.farm_id', m.id, m.run_id, m.farm_id, g.farm_id
FROM resource_movements m LEFT JOIN equipment_runs r ON r.id = m.run_id
LEFT JOIN equipment e ON e.id = r.equipment_id LEFT JOIN zones z ON z.id = e.zone_id
LEFT JOIN greenhouses g ON g.id = z.greenhouse_id
WHERE m.direction = 'USE' AND m.farm_id IS DISTINCT FROM g.farm_id
UNION ALL
SELECT 'resource_movements.pump', m.id, m.run_id, e.id, NULL::bigint
FROM resource_movements m LEFT JOIN equipment_runs r ON r.id = m.run_id
LEFT JOIN equipment e ON e.id = r.equipment_id
WHERE m.kind = 'WATER_L' AND m.direction = 'USE' AND e.kind IS DISTINCT FROM 'PUMP'
ORDER BY 1, 2;
COMMIT;
