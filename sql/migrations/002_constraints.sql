CREATE UNIQUE INDEX uq_active_planting ON plantings(zone_id) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX uq_open_run ON equipment_runs(equipment_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX uq_active_zone_alert ON alerts(zone_id, code) WHERE zone_id IS NOT NULL AND status <> 'RESOLVED';
CREATE UNIQUE INDEX uq_active_farm_alert ON alerts(farm_id, code) WHERE zone_id IS NULL AND status <> 'RESOLVED';
CREATE INDEX ix_movements_farm_time ON resource_movements(farm_id, occurred_at);
CREATE INDEX ix_harvests_planting_time ON harvests(planting_id, harvested_at);

CREATE FUNCTION guard_reading() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sensor sensors%ROWTYPE;
BEGIN
    SELECT * INTO STRICT sensor FROM sensors WHERE id = NEW.sensor_id;
    IF (sensor.kind = 'TEMP' AND NEW.value NOT BETWEEN -20 AND 60)
       OR (sensor.kind = 'MOISTURE' AND NEW.value NOT BETWEEN 0 AND 100)
       OR (NEW.planting_id IS NOT NULL AND NOT EXISTS (
           SELECT FROM plantings WHERE id = NEW.planting_id AND zone_id = sensor.zone_id)) THEN
        RAISE check_violation USING MESSAGE = 'Invalid reading';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER reading_guard BEFORE INSERT OR UPDATE ON sensor_readings
FOR EACH ROW EXECUTE FUNCTION guard_reading();

CREATE FUNCTION guard_harvest() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM plantings WHERE id = NEW.planting_id
                   AND status = 'ACTIVE' AND planted_at <= NEW.harvested_at FOR UPDATE) THEN
        RAISE check_violation USING MESSAGE = 'Invalid harvest planting or date';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER harvest_guard BEFORE INSERT ON harvests FOR EACH ROW EXECUTE FUNCTION guard_harvest();

CREATE FUNCTION init_zone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO zone_state (zone_id) VALUES (NEW.id);
    INSERT INTO sensors (zone_id, kind) VALUES (NEW.id, 'TEMP'), (NEW.id, 'MOISTURE');
    INSERT INTO equipment (zone_id, kind, power_kw, flow_l_min)
        VALUES (NEW.id, 'PUMP', 0.3, 1), (NEW.id, 'FAN', 0.5, 0);
    RETURN NEW;
END $$;

CREATE TRIGGER zone_init AFTER INSERT ON zones FOR EACH ROW EXECUTE FUNCTION init_zone();
