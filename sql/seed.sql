DO $$
DECLARE farm bigint;
BEGIN
    IF EXISTS (SELECT FROM simulation_state) THEN
        RETURN;
    END IF;
    INSERT INTO farms (name, water_price_per_l, energy_price_per_kwh)
        VALUES ('SmartFarm', 0.1, 5) RETURNING id INTO farm;
    INSERT INTO simulation_state (farm_id, simulated_at, seed) VALUES (farm, '2026-01-01T08:00:00Z', 42);
    INSERT INTO greenhouses (farm_id, name) VALUES (farm, 'Теплица 1'), (farm, 'Теплица 2');

    INSERT INTO zones (greenhouse_id, name, area_m2)
    SELECT g.id, z.zone_name, z.area
    FROM (VALUES ('Теплица 1', 'A', 50), ('Теплица 1', 'B', 50),
                 ('Теплица 2', 'C', 40), ('Теплица 2', 'D', 40)) z(house_name, zone_name, area)
    JOIN greenhouses g ON g.name = z.house_name AND g.farm_id = farm ORDER BY z.zone_name;

    INSERT INTO crops (name, growth_days, yield_kg_m2, moisture_min, moisture_target, moisture_max, temp_min, temp_target, temp_max)
        VALUES ('Томаты', 90, 3, 55, 65, 75, 20, 25, 28),
               ('Огурцы', 60, 4, 60, 72, 85, 21, 26, 30),
               ('Салат', 35, 2, 50, 65, 80, 15, 20, 24);

    INSERT INTO plantings (zone_id, crop_id, quantity, planted_at, expected_at, expected_kg, area_m2_snapshot,
                           moisture_min, moisture_target, moisture_max, temp_min, temp_target, temp_max)
    SELECT z.id, c.id, 20, s.simulated_at, s.simulated_at + make_interval(days => c.growth_days),
           z.area_m2 * c.yield_kg_m2, z.area_m2, c.moisture_min, c.moisture_target, c.moisture_max,
           c.temp_min, c.temp_target, c.temp_max
    FROM (VALUES ('A', 'Томаты'), ('B', 'Огурцы'), ('C', 'Салат')) p(zone_name, crop_name)
    JOIN zones z ON z.name = p.zone_name JOIN greenhouses g ON z.greenhouse_id = g.id AND g.farm_id = farm
    JOIN crops c ON c.name = p.crop_name JOIN simulation_state s ON s.farm_id = farm ORDER BY z.id;

    UPDATE zone_state zs SET temperature_c = v.temp, moisture_pct = v.moisture
    FROM zones z, (VALUES ('A', 26, 35), ('B', 32, 70), ('C', 20, 65), ('D', 24, 65)) v(zone_name, temp, moisture)
    WHERE zs.zone_id = z.id AND z.name = v.zone_name;
    INSERT INTO sensor_readings (sensor_id, planting_id, measured_at, value)
    SELECT s.id, p.id, ss.simulated_at, CASE s.kind WHEN 'TEMP' THEN zs.temperature_c ELSE zs.moisture_pct END
    FROM sensors s JOIN zone_state zs ON zs.zone_id = s.zone_id
    LEFT JOIN plantings p ON p.zone_id = s.zone_id JOIN simulation_state ss ON ss.farm_id = farm;

    PERFORM seed_crop_varieties();

    INSERT INTO resource_balances (farm_id) VALUES (farm);
    CALL refill_water(farm, 180, 'seed-water', '2026-01-01T08:00:00Z');
END $$;
