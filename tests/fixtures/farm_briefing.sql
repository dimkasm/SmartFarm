-- Additive synthetic data for an isolated SmartFarm database.
DO $$
DECLARE
    farm_one bigint;
    farm_two bigint;
    house bigint;
    zone_id_for_test bigint;
    planting bigint;
    variety bigint := (SELECT id FROM crops ORDER BY id LIMIT 1);
    first_clock timestamptz := '2026-01-03T09:20:00Z';
    second_clock timestamptz := '2026-01-09T08:00:00Z';
    spec record;
BEGIN
    INSERT INTO farms (name) VALUES ('Демо сводки · Северная') RETURNING id INTO farm_one;
    INSERT INTO farms (name) VALUES ('Демо сводки · Долина') RETURNING id INTO farm_two;
    INSERT INTO simulation_state (farm_id, simulated_at, seed)
    VALUES (farm_one, first_clock, 11), (farm_two, second_clock, 22);
    INSERT INTO resource_balances (farm_id, water_l) VALUES (farm_one, 0), (farm_two, 73);
    INSERT INTO alerts (farm_id, zone_id, code, severity, opened_at)
    VALUES (farm_one, NULL, 'WATER_EMPTY', 'CRITICAL', first_clock);

    INSERT INTO greenhouses (farm_id, name) VALUES (farm_one, 'Теплица сводки') RETURNING id INTO house;
    FOR spec IN
        SELECT * FROM (VALUES
            ('Грядка с томатами', 32, first_clock, true),
            ('Грядка без свежих замеров', 20, first_clock - interval '15 minutes', false),
            ('Грядка ровно на пороге', 35, first_clock - interval '10 minutes', false)
        ) v(name, moisture, measured_at, watered)
    LOOP
        INSERT INTO zones (greenhouse_id, name, area_m2) VALUES (house, spec.name, 20) RETURNING id INTO zone_id_for_test;
        INSERT INTO plantings (zone_id, crop_id, quantity, planted_at, expected_at, expected_kg, area_m2_snapshot,
                               moisture_min, moisture_target, moisture_max, temp_min, temp_target, temp_max)
        VALUES (zone_id_for_test, variety, 10, first_clock - interval '1 day', first_clock + interval '30 days',
                40, 20, 35, 65, 75, 20, 25, 28) RETURNING id INTO planting;
        INSERT INTO sensor_readings (sensor_id, planting_id, measured_at, value)
        SELECT id, planting, spec.measured_at, spec.moisture FROM sensors WHERE zone_id = zone_id_for_test AND kind = 'MOISTURE';
        IF spec.watered THEN
            INSERT INTO equipment_runs (equipment_id, planting_id, mode, started_at, ended_at, start_reason, end_reason)
            SELECT id, planting, 'AUTO', first_clock - interval '2 hours', first_clock - interval '90 minutes',
                   'AUTO', 'TARGET_REACHED'
            FROM equipment WHERE zone_id = zone_id_for_test AND kind = 'PUMP';
        END IF;
    END LOOP;

    INSERT INTO greenhouses (farm_id, name) VALUES (farm_two, 'Теплица Долины') RETURNING id INTO house;
    INSERT INTO zones (greenhouse_id, name, area_m2) VALUES (house, 'Грядка Долины', 20) RETURNING id INTO zone_id_for_test;
    INSERT INTO plantings (zone_id, crop_id, quantity, planted_at, expected_at, expected_kg, area_m2_snapshot,
                           moisture_min, moisture_target, moisture_max, temp_min, temp_target, temp_max)
    VALUES (zone_id_for_test, variety, 10, second_clock - interval '1 day', second_clock + interval '30 days',
            40, 20, 35, 65, 75, 20, 25, 28) RETURNING id INTO planting;
    INSERT INTO sensor_readings (sensor_id, planting_id, measured_at, value)
    SELECT id, planting, second_clock, CASE kind WHEN 'MOISTURE' THEN 58 ELSE 33 END
    FROM sensors WHERE zone_id = zone_id_for_test;
    INSERT INTO alerts (farm_id, zone_id, code, severity, opened_at)
    VALUES (farm_two, zone_id_for_test, 'HIGH_TEMP', 'WARNING', second_clock);
END $$;
