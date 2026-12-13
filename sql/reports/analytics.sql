WITH period AS (
    SELECT %(start)s::timestamptz AS start_at, %(end)s::timestamptz AS end_at
), farm_zones AS (
    SELECT z.id, z.name, g.farm_id
    FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
    WHERE g.farm_id = %(farm_id)s AND (%(zone_id)s::bigint IS NULL OR z.id = %(zone_id)s)
), usage AS (
    SELECT e.zone_id,
           sum(m.quantity) FILTER (WHERE m.kind = 'WATER_L') AS water_l,
           sum(m.quantity) FILTER (WHERE m.kind = 'ENERGY_KWH') AS energy_kwh,
           sum(m.quantity * m.unit_price) AS resource_cost
    FROM resource_movements m JOIN equipment_runs r ON r.id = m.run_id
    JOIN equipment e ON e.id = r.equipment_id JOIN farm_zones z ON z.id = e.zone_id CROSS JOIN period
    WHERE m.direction = 'USE' AND m.occurred_at >= start_at AND m.occurred_at < end_at
    GROUP BY e.zone_id
), runtime AS (
    SELECT e.zone_id,
           sum(minutes) FILTER (WHERE e.kind = 'PUMP') AS pump_runtime_min,
           sum(minutes) FILTER (WHERE e.kind = 'FAN') AS fan_runtime_min
    FROM equipment_runs r JOIN equipment e ON e.id = r.equipment_id
    JOIN farm_zones z ON z.id = e.zone_id JOIN simulation_state sim ON sim.farm_id = z.farm_id CROSS JOIN period
    CROSS JOIN LATERAL (
        SELECT greatest(0, extract(epoch FROM
            least(coalesce(r.ended_at, sim.simulated_at), end_at) - greatest(r.started_at, start_at)) / 60) AS minutes
    ) overlap
    WHERE r.started_at < end_at AND coalesce(r.ended_at, sim.simulated_at) > start_at
    GROUP BY e.zone_id
), harvest AS (
    SELECT p.zone_id, sum(h.total_kg - h.waste_kg) AS good_kg, sum(h.waste_kg) AS waste_kg
    FROM harvests h JOIN plantings p ON p.id = h.planting_id JOIN farm_zones z ON z.id = p.zone_id CROSS JOIN period
    WHERE h.harvested_at >= start_at AND h.harvested_at < end_at
    GROUP BY p.zone_id
), readings AS (
    SELECT s.zone_id, count(*) AS readings_count,
           count(*) FILTER (WHERE CASE s.kind
               WHEN 'TEMP' THEN r.value NOT BETWEEN p.temp_min AND p.temp_max
               WHEN 'MOISTURE' THEN r.value NOT BETWEEN p.moisture_min AND p.moisture_max
           END) AS out_of_range_count
    FROM sensor_readings r JOIN sensors s ON s.id = r.sensor_id
    JOIN plantings p ON p.id = r.planting_id JOIN farm_zones z ON z.id = s.zone_id CROSS JOIN period
    WHERE r.measured_at >= start_at AND r.measured_at < end_at
    GROUP BY s.zone_id
), per_zone AS (
    SELECT z.id AS zone_id, z.name AS zone_name, coalesce(u.water_l, 0) AS water_l,
           coalesce(u.energy_kwh, 0) AS energy_kwh, coalesce(u.resource_cost, 0) AS resource_cost,
           coalesce(h.good_kg, 0) AS good_kg, coalesce(h.waste_kg, 0) AS waste_kg,
           round(coalesce(t.pump_runtime_min, 0), 4) AS pump_runtime_min,
           round(coalesce(t.fan_runtime_min, 0), 4) AS fan_runtime_min,
           coalesce(r.readings_count, 0) AS readings_count, coalesce(r.out_of_range_count, 0) AS out_of_range_count
    FROM farm_zones z LEFT JOIN usage u ON u.zone_id = z.id LEFT JOIN runtime t ON t.zone_id = z.id
    LEFT JOIN harvest h ON h.zone_id = z.id LEFT JOIN readings r ON r.zone_id = z.id
), rows_and_totals AS (
    SELECT * FROM per_zone
    UNION ALL
    SELECT NULL, NULL, coalesce(sum(water_l), 0), coalesce(sum(energy_kwh), 0), coalesce(sum(resource_cost), 0),
           coalesce(sum(good_kg), 0), coalesce(sum(waste_kg), 0), coalesce(sum(pump_runtime_min), 0),
           coalesce(sum(fan_runtime_min), 0), coalesce(sum(readings_count), 0)::bigint,
           coalesce(sum(out_of_range_count), 0)::bigint
    FROM per_zone
)
SELECT *, round(100.0 * out_of_range_count / nullif(readings_count, 0), 4) AS out_of_range_pct
FROM rows_and_totals ORDER BY zone_id NULLS LAST;
