-- $1 source_key, $2 inclusive from, $3 exclusive to, $4 hour or day.
-- Returns one JSONB report for a known source and valid parameters.
WITH request AS NOT MATERIALIZED (
    SELECT
        s.source_key,
        s.site_name,
        s.compartment,
        s.source_doi,
        s.license,
        s.timezone,
        $2::timestamp without time zone AS from_at,
        $3::timestamp without time zone AS to_at,
        $4::text AS bucket
    FROM archive.climate_sources AS s
    WHERE s.source_key = $1::text
      AND $4::text IN ('hour', 'day')
      AND isfinite($2::timestamp without time zone)
      AND isfinite($3::timestamp without time zone)
      AND $2::timestamp without time zone <= $3::timestamp without time zone
),
bucket_stats AS (
    SELECT
        date_trunc(r.bucket, m.recorded_at) AS bucket_start,
        count(*) AS rows_count,
        -- Arrays hold observations, minimum, average and maximum in that order.
        ARRAY[count(m.vapor_pressure_deficit_kpa), min(m.vapor_pressure_deficit_kpa),
              avg(m.vapor_pressure_deficit_kpa), max(m.vapor_pressure_deficit_kpa)] AS vapor_pressure_deficit_kpa,
        ARRAY[count(m.air_water_deficit_g_m3), min(m.air_water_deficit_g_m3),
              avg(m.air_water_deficit_g_m3), max(m.air_water_deficit_g_m3)] AS air_water_deficit_g_m3,
        ARRAY[count(m.absolute_air_humidity_g_m3), min(m.absolute_air_humidity_g_m3),
              avg(m.absolute_air_humidity_g_m3), max(m.absolute_air_humidity_g_m3)] AS absolute_air_humidity_g_m3,
        ARRAY[count(m.relative_air_humidity_pct), min(m.relative_air_humidity_pct),
              avg(m.relative_air_humidity_pct), max(m.relative_air_humidity_pct)] AS relative_air_humidity_pct,
        ARRAY[count(m.wet_bulb_temperature_0_c), min(m.wet_bulb_temperature_0_c),
              avg(m.wet_bulb_temperature_0_c), max(m.wet_bulb_temperature_0_c)] AS wet_bulb_temperature_0_c,
        ARRAY[count(m.air_temperature_0_c), min(m.air_temperature_0_c),
              avg(m.air_temperature_0_c), max(m.air_temperature_0_c)] AS air_temperature_0_c,
        ARRAY[count(m.wet_bulb_temperature_1_c), min(m.wet_bulb_temperature_1_c),
              avg(m.wet_bulb_temperature_1_c), max(m.wet_bulb_temperature_1_c)] AS wet_bulb_temperature_1_c,
        ARRAY[count(m.circulation_fan_signal), min(m.circulation_fan_signal),
              avg(m.circulation_fan_signal), max(m.circulation_fan_signal)] AS circulation_fan_signal,
        ARRAY[count(m.ventilation_setpoint_c), min(m.ventilation_setpoint_c),
              avg(m.ventilation_setpoint_c), max(m.ventilation_setpoint_c)] AS ventilation_setpoint_c,
        ARRAY[count(m.window_0_position_pct), min(m.window_0_position_pct),
              avg(m.window_0_position_pct), max(m.window_0_position_pct)] AS window_0_position_pct,
        ARRAY[count(m.window_1_position_pct), min(m.window_1_position_pct),
              avg(m.window_1_position_pct), max(m.window_1_position_pct)] AS window_1_position_pct,
        ARRAY[count(m.window_2_position_pct), min(m.window_2_position_pct),
              avg(m.window_2_position_pct), max(m.window_2_position_pct)] AS window_2_position_pct,
        ARRAY[count(m.air_temperature_1_c), min(m.air_temperature_1_c),
              avg(m.air_temperature_1_c), max(m.air_temperature_1_c)] AS air_temperature_1_c
    FROM request AS r
    JOIN archive.climate_measurements AS m
      ON m.source_key = r.source_key
     AND m.recorded_at >= r.from_at
     AND m.recorded_at < r.to_at
    GROUP BY GROUPING SETS ((), (date_trunc(r.bucket, m.recorded_at)))
),
signals AS (
    SELECT
        b.bucket_start,
        b.rows_count,
        s.signal,
        s.unit,
        s.stats[1]::bigint AS observations,
        s.stats[2] AS min_value,
        s.stats[3] AS avg_value,
        s.stats[4] AS max_value
    FROM bucket_stats AS b
    CROSS JOIN LATERAL (
        VALUES
            ('vapor_pressure_deficit_kpa', 'kPa', b.vapor_pressure_deficit_kpa),
            ('air_water_deficit_g_m3', 'g/m³', b.air_water_deficit_g_m3),
            ('absolute_air_humidity_g_m3', 'g/m³', b.absolute_air_humidity_g_m3),
            ('relative_air_humidity_pct', '%', b.relative_air_humidity_pct),
            ('wet_bulb_temperature_0_c', '°C', b.wet_bulb_temperature_0_c),
            ('air_temperature_0_c', '°C', b.air_temperature_0_c),
            ('wet_bulb_temperature_1_c', '°C', b.wet_bulb_temperature_1_c),
            ('circulation_fan_signal', 'signal', b.circulation_fan_signal),
            ('ventilation_setpoint_c', '°C', b.ventilation_setpoint_c),
            ('window_0_position_pct', '%', b.window_0_position_pct),
            ('window_1_position_pct', '%', b.window_1_position_pct),
            ('window_2_position_pct', '%', b.window_2_position_pct),
            ('air_temperature_1_c', '°C', b.air_temperature_1_c)
    ) AS s(signal, unit, stats)
),
per_signal AS (
    SELECT
        signal,
        max(rows_count) FILTER (WHERE bucket_start IS NULL) AS rows_count,
        jsonb_agg(
            jsonb_build_object(
                'unit', unit,
                'min', min_value,
                'avg', avg_value,
                'max', max_value,
                'observations', observations,
                'missing', rows_count - observations,
                'coverage_pct', 100 * observations::numeric / nullif(rows_count, 0)
            )
        ) FILTER (WHERE bucket_start IS NULL) -> 0 AS metrics,
        coalesce(
            jsonb_agg(
                jsonb_build_object(
                    'bucket_start', bucket_start,
                    'min', min_value,
                    'avg', avg_value,
                    'max', max_value,
                    'observations', observations
                ) ORDER BY bucket_start
            ) FILTER (WHERE bucket_start IS NOT NULL),
            '[]'::jsonb
        ) AS points
    FROM signals
    GROUP BY signal
),
report AS (
    SELECT
        max(rows_count) AS rows_count,
        jsonb_object_agg(signal, metrics) AS metrics,
        jsonb_object_agg(signal, points) AS series
    FROM per_signal
)
SELECT jsonb_build_object(
    'source', r.source_key,
    'site_name', r.site_name,
    'section', r.compartment,
    'source_doi', r.source_doi,
    'license', r.license,
    'timezone', r.timezone,
    'first_reading', (SELECT min(recorded_at) FROM archive.climate_measurements WHERE source_key = r.source_key),
    'last_reading', (SELECT max(recorded_at) FROM archive.climate_measurements WHERE source_key = r.source_key),
    'from', r.from_at,
    'to', r.to_at,
    'bucket', r.bucket,
    'rows_count', a.rows_count,
    'metrics', a.metrics,
    'series', a.series
) AS report
FROM request AS r
CROSS JOIN report AS a;
