INSERT INTO archive.climate_sources (
    source_key, site_name, compartment, source_doi, license, timezone
) VALUES
    ('archive_fixture', 'Fixture', '0', 'fixture', 'fixture', NULL),
    ('archive_other', 'Other fixture', '1', 'fixture', 'fixture', 'Europe/Madrid');

INSERT INTO archive.climate_measurements (
    source_key, recorded_at, vapor_pressure_deficit_kpa, air_water_deficit_g_m3,
    absolute_air_humidity_g_m3, relative_air_humidity_pct, wet_bulb_temperature_0_c,
    air_temperature_0_c, wet_bulb_temperature_1_c, circulation_fan_signal,
    ventilation_setpoint_c, window_0_position_pct, window_1_position_pct,
    window_2_position_pct, air_temperature_1_c
) VALUES
    ('archive_fixture', '2025-01-01 23:49:59', 999, 999, 999, 999, 999, 999, 999, 999, 999, 999, 999, 999, 999),
    ('archive_fixture', '2025-01-01 23:50', 1, 2, 3, 70, 10, 20, NULL, 0, 25, 0, 10, 20, 99),
    ('archive_fixture', '2025-01-01 23:59:59.999999', 3, NULL, 5, NULL, NULL, NULL, NULL, 0.5, 27, 50, NULL, 30, 101),
    ('archive_fixture', '2025-01-02 00:00', 5, 4, NULL, 90, 12, 30, NULL, 1, 29, 100, 30, NULL, NULL),
    ('archive_fixture', '2025-01-02 02:15', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
    ('archive_fixture', '2025-01-02 03:00', 999, 999, 999, 999, 999, 999, 999, 999, 999, 999, 999, 999, 999),
    ('archive_other', '2025-01-02 00:00', 999, 999, 999, 999, 999, 999, 999, 999, 999, 999, 999, 999, 999);

ANALYZE archive.climate_measurements;
