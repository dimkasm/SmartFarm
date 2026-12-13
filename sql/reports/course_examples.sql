-- Read/write examples against an initialized local database. The transaction rolls back.
\set ON_ERROR_STOP on
BEGIN;
SELECT farm_id FROM simulation_state FOR UPDATE;

-- CRUD. The new zone initializer also creates sensors, equipment and physical state.
INSERT INTO zones (greenhouse_id, name, area_m2)
SELECT min(id), 'Курсовой пример SQL', 25 FROM greenhouses
RETURNING id \gset
SELECT id, name, area_m2 FROM zones WHERE id = :id;
UPDATE zones SET area_m2 = 30 WHERE id = :id RETURNING area_m2;
DELETE FROM zones WHERE id = :id;

-- Five-table join with filters.
SELECT f.name AS farm, g.name AS greenhouse, z.name AS zone, c.name AS crop, p.quantity
FROM plantings p JOIN zones z ON z.id = p.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id
JOIN farms f ON f.id = g.farm_id JOIN crops c ON c.id = p.crop_id
WHERE p.status = 'ACTIVE' AND z.area_m2 >= 40 ORDER BY z.id;

-- Explicit join to the crop used for a harvest.
SELECT c.name, h.harvested_at, h.total_kg - h.waste_kg AS good_kg
FROM harvests h JOIN plantings p ON p.id = h.planting_id JOIN crops c ON c.id = p.crop_id;

-- Grouping and a nested SELECT compare water used in each zone with the farm's average zone usage.
WITH by_zone AS (
    SELECT z.id, z.name, coalesce(sum(m.quantity) FILTER (WHERE m.kind = 'WATER_L'), 0) AS water_used
    FROM zones z LEFT JOIN equipment e ON e.zone_id = z.id
    LEFT JOIN equipment_runs r ON r.equipment_id = e.id LEFT JOIN resource_movements m ON m.run_id = r.id
    GROUP BY z.id, z.name
)
SELECT name, water_used FROM by_zone WHERE water_used > (SELECT avg(water_used) FROM by_zone);

-- CALL adds a ledger entry; the trigger updates the balance within this transaction.
SELECT farm_id, simulated_at FROM simulation_state \gset
SELECT water_l FROM resource_balances WHERE farm_id = :farm_id;
CALL refill_water(:farm_id, 10, 'course-example-refill', :'simulated_at');
SELECT water_l FROM resource_balances WHERE farm_id = :farm_id;
CALL refill_water(:farm_id, 10, 'course-example-refill', :'simulated_at');
SELECT water_l FROM resource_balances WHERE farm_id = :farm_id;

SELECT sensor_id, measured_at, value,
       round(avg(value) OVER (PARTITION BY sensor_id ORDER BY measured_at ROWS BETWEEN 11 PRECEDING AND CURRENT ROW), 4) AS moving_avg
FROM sensor_readings ORDER BY sensor_id, measured_at;
ROLLBACK;
