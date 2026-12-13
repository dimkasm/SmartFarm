CREATE VIEW v_latest_readings AS
SELECT s.id, s.zone_id, s.kind, s.status, r.value, r.measured_at
FROM sensors s LEFT JOIN LATERAL (
    SELECT value, measured_at FROM sensor_readings WHERE sensor_id = s.id
    ORDER BY measured_at DESC LIMIT 1
) r ON true;

CREATE VIEW v_zone_overview AS
SELECT z.*, g.name AS greenhouse_name, g.farm_id, zs.scenario, p.id AS active_planting_id
FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
JOIN zone_state zs ON zs.zone_id = z.id
LEFT JOIN plantings p ON p.zone_id = z.id AND p.status = 'ACTIVE';

CREATE VIEW v_equipment AS
SELECT e.*, r.id AS run_id, r.id IS NOT NULL AS is_on
FROM equipment e LEFT JOIN equipment_runs r ON r.equipment_id = e.id AND r.ended_at IS NULL;
