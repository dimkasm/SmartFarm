-- Only on a seeded teaching database. Use psql -X -v farm_id=2 -f sql/reports/course_examples.sql
-- ROLLBACK preserves rows, not identity sequences. Missing/empty target fails before CRUD.
\set ON_ERROR_STOP on
BEGIN;
\if :{?farm_id}
\else
-- Retain the single-farm command from docs/team/01-db.md; never guess among several farms.
SELECT min(id) AS farm_id FROM farms HAVING count(*) = 1 \gset
\endif
SELECT farm_id AS chosen_farm, simulated_at, gen_random_uuid() AS refill_key
FROM simulation_state WHERE farm_id = :'farm_id'::bigint FOR UPDATE \gset
SELECT id AS house FROM greenhouses WHERE farm_id = :chosen_farm ORDER BY id LIMIT 1 \gset
SELECT :chosen_farm AS farm_id, :house AS greenhouse_id;

-- CRUD. The new zone initializer also creates sensors, equipment and physical state.
INSERT INTO zones (greenhouse_id, name, area_m2)
VALUES (:house, 'Курсовой пример SQL ' || :'refill_key', 25)
RETURNING id \gset
SELECT id, name, area_m2 FROM zones WHERE id = :id;
UPDATE zones SET area_m2 = 30 WHERE id = :id RETURNING area_m2;
DELETE FROM zones WHERE id = :id;

-- Five-table join with filters.
SELECT f.name AS farm, g.name AS greenhouse, z.name AS zone, c.name AS crop, p.quantity
FROM plantings p JOIN zones z ON z.id = p.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id
JOIN farms f ON f.id = g.farm_id JOIN crops c ON c.id = p.crop_id
WHERE f.id = :chosen_farm AND p.status = 'ACTIVE' AND z.area_m2 >= 40 ORDER BY z.id;

-- Explicit join to the crop used for a harvest.
SELECT c.name, h.harvested_at, h.total_kg - h.waste_kg AS good_kg
FROM harvests h JOIN plantings p ON p.id = h.planting_id JOIN crops c ON c.id = p.crop_id
JOIN zones z ON z.id = p.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id
WHERE g.farm_id = :chosen_farm ORDER BY h.harvested_at, h.id;

-- Grouping and a nested SELECT compare water used in each zone with the farm's average zone usage.
WITH by_zone AS (
    SELECT z.id, z.name, coalesce(sum(m.quantity) FILTER (WHERE m.kind = 'WATER_L'), 0) AS water_used
    FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
    LEFT JOIN equipment e ON e.zone_id = z.id
    LEFT JOIN equipment_runs r ON r.equipment_id = e.id
    LEFT JOIN resource_movements m ON m.run_id = r.id AND m.farm_id = g.farm_id
    WHERE g.farm_id = :chosen_farm
    GROUP BY z.id, z.name
)
SELECT name, water_used FROM by_zone WHERE water_used > (SELECT avg(water_used) FROM by_zone);

-- CALL adds one ledger entry; replay of the exact key does not credit the balance twice.
SELECT water_l FROM resource_balances WHERE farm_id = :chosen_farm;
CALL refill_water(:chosen_farm, 10, :'refill_key', :'simulated_at');
SELECT water_l FROM resource_balances WHERE farm_id = :chosen_farm;
CALL refill_water(:chosen_farm, 10, :'refill_key', :'simulated_at');
SELECT water_l FROM resource_balances WHERE farm_id = :chosen_farm;

SELECT r.sensor_id, r.measured_at, r.value,
       round(avg(r.value) OVER (PARTITION BY r.sensor_id ORDER BY r.measured_at ROWS BETWEEN 11 PRECEDING AND CURRENT ROW), 4) AS moving_avg
FROM sensor_readings r JOIN sensors s ON s.id = r.sensor_id
JOIN zones z ON z.id = s.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id
WHERE g.farm_id = :chosen_farm ORDER BY r.sensor_id, r.measured_at;
ROLLBACK;
