CREATE SCHEMA archive;

CREATE TABLE archive.climate_sources (
    source_key text PRIMARY KEY,
    site_name text NOT NULL,
    compartment text NOT NULL,
    source_doi text NOT NULL,
    license text NOT NULL,
    timezone text
);

INSERT INTO archive.climate_sources (
    source_key, site_name, compartment, source_doi, license, timezone
) VALUES (
    'cartagena_comp0', 'Cartagena, Spain', '0', '10.5281/zenodo.21037154', 'CC BY 4.0', NULL
);

CREATE TABLE archive.climate_measurements (
    source_key text REFERENCES archive.climate_sources (source_key),
    recorded_at timestamp without time zone,
    vapor_pressure_deficit_kpa numeric,
    air_water_deficit_g_m3 numeric,
    absolute_air_humidity_g_m3 numeric,
    relative_air_humidity_pct numeric,
    wet_bulb_temperature_0_c numeric,
    air_temperature_0_c numeric,
    wet_bulb_temperature_1_c numeric,
    circulation_fan_signal numeric,
    ventilation_setpoint_c numeric,
    window_0_position_pct numeric,
    window_1_position_pct numeric,
    window_2_position_pct numeric,
    air_temperature_1_c numeric,
    PRIMARY KEY (source_key, recorded_at)
);

COMMENT ON TABLE archive.climate_measurements IS
    'Archived greenhouse observations with numeric values and NULLs preserved from the source.';
COMMENT ON COLUMN archive.climate_sources.timezone IS
    'Source time zone, or NULL when the source provides no verified time zone.';
COMMENT ON COLUMN archive.climate_measurements.recorded_at IS
    'Timestamp as published, without time zone conversion.';
COMMENT ON COLUMN archive.climate_measurements.circulation_fan_signal IS
    'Original source signal. Values 0 and 1 are binary states; 0.5 is retained as published.';
