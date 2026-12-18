-- Run with psql -X -v ON_ERROR_STOP=1 -f sql/checks/preflight_011.sql.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT expected.name, EXISTS (
    SELECT FROM public.schema_migrations WHERE name = expected.name
) AS applied
FROM (VALUES ('007_numeric_nan.sql'), ('007_greenhouse_layout.sql'), ('008_crop_types.sql'),
             ('009_farms.sql'), ('010_scope_integrity.sql'), ('011_numeric_integrity.sql')) AS expected(name);

SELECT EXISTS (
    SELECT FROM pg_attribute
    WHERE attrelid = 'public.greenhouses'::regclass AND attname = 'area_m2'
      AND NOT attisdropped AND NOT attnotnull
      AND format_type(atttypid, atttypmod) = 'numeric(14,4)'
) AS multifarm_area_ready;

-- Show the definitions occupying 007/011 constraint names for comparison.
SELECT conrelid::regclass AS relation, conname, convalidated, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE connamespace = 'public'::regnamespace
  AND conname IN (
      'ck_farms_no_nan',
      'ck_greenhouses_no_nan',
      'ck_zones_no_nan',
      'ck_crops_no_nan',
      'ck_plantings_no_nan',
      'ck_equipment_no_nan',
      'ck_resource_balances_no_nan',
      'ck_resource_movements_no_nan',
      'ck_harvests_no_nan'
  )
ORDER BY conrelid::regclass::text, conname;

SELECT oid::regprocedure AS routine, md5(prosrc) AS body_md5, pg_get_functiondef(oid)
FROM pg_proc
WHERE oid IN (
    'public.refill_water(bigint,numeric,text,timestamptz)'::regprocedure,
    'public.consume_water(bigint,bigint,numeric,text,timestamptz)'::regprocedure
)
ORDER BY proname;

-- One result per affected row and column. The JSON lookup for the optional
-- area lets the same diagnostic report findings on the pre-multifarm RC.
SELECT relation, row_id, column_name FROM (
    SELECT 'farms', id, field.column_name
    FROM public.farms
    CROSS JOIN LATERAL (VALUES ('water_price_per_l', water_price_per_l), ('energy_price_per_kwh', energy_price_per_kwh)) AS field(column_name, value)
    WHERE field.value = 'NaN'::numeric
    UNION ALL
    SELECT 'greenhouses', g.id, 'area_m2'
    FROM public.greenhouses AS g
    WHERE to_jsonb(g)->>'area_m2' = 'NaN'
    UNION ALL
    SELECT 'zones', id, field.column_name
    FROM public.zones
    CROSS JOIN LATERAL (VALUES ('area_m2', area_m2)) AS field(column_name, value)
    WHERE field.value = 'NaN'::numeric
    UNION ALL
    SELECT 'crops', id, field.column_name
    FROM public.crops
    CROSS JOIN LATERAL (VALUES ('yield_kg_m2', yield_kg_m2), ('temp_max', temp_max)) AS field(column_name, value)
    WHERE field.value = 'NaN'::numeric
    UNION ALL
    SELECT 'plantings', id, field.column_name
    FROM public.plantings
    CROSS JOIN LATERAL (VALUES ('expected_kg', expected_kg), ('area_m2_snapshot', area_m2_snapshot), ('temp_max', temp_max)) AS field(column_name, value)
    WHERE field.value = 'NaN'::numeric
    UNION ALL
    SELECT 'equipment', id, field.column_name
    FROM public.equipment
    CROSS JOIN LATERAL (VALUES ('power_kw', power_kw), ('flow_l_min', flow_l_min)) AS field(column_name, value)
    WHERE field.value = 'NaN'::numeric
    UNION ALL
    SELECT 'resource_balances', farm_id, field.column_name
    FROM public.resource_balances
    CROSS JOIN LATERAL (VALUES ('water_l', water_l)) AS field(column_name, value)
    WHERE field.value = 'NaN'::numeric
    UNION ALL
    SELECT 'resource_movements', id, field.column_name
    FROM public.resource_movements
    CROSS JOIN LATERAL (VALUES ('quantity', quantity), ('unit_price', unit_price)) AS field(column_name, value)
    WHERE field.value = 'NaN'::numeric
    UNION ALL
    SELECT 'harvests', id, field.column_name
    FROM public.harvests
    CROSS JOIN LATERAL (VALUES ('total_kg', total_kg), ('waste_kg', waste_kg)) AS field(column_name, value)
    WHERE field.value = 'NaN'::numeric
) AS bad(relation, row_id, column_name)
ORDER BY relation, row_id, column_name;

COMMIT;
