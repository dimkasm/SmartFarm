CREATE VIEW v_planting_harvest AS
SELECT p.id AS planting_id, p.zone_id, c.name AS crop_name, p.status, p.expected_kg,
       coalesce(h.total_kg, 0) AS total_kg, coalesce(h.good_kg, 0) AS good_kg,
       coalesce(h.waste_kg, 0) AS waste_kg,
       round(coalesce(h.good_kg, 0) / p.area_m2_snapshot, 4) AS yield_kg_m2,
       round(100 * coalesce(h.good_kg, 0) / p.expected_kg, 4) AS completion_pct,
       p.planted_at, p.finished_at
FROM plantings p JOIN crops c ON c.id = p.crop_id
LEFT JOIN (
    SELECT planting_id, sum(total_kg) AS total_kg, sum(waste_kg) AS waste_kg,
           sum(total_kg - waste_kg) AS good_kg
    FROM harvests GROUP BY planting_id
) h ON h.planting_id = p.id;
