SELECT planting_id, zone_id, crop_name, status, expected_kg, good_kg, waste_kg,
       yield_kg_m2, completion_pct, planted_at, finished_at
FROM v_planting_harvest
WHERE planted_at < %(end)s AND (finished_at IS NULL OR finished_at >= %(start)s)
AND (%(zone_id)s::bigint IS NULL OR zone_id = %(zone_id)s)
ORDER BY planted_at DESC, planting_id DESC;
