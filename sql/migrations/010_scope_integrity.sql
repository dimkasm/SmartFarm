-- Run via scripts.migrate: DDL, validation and the migration marker share its transaction.
-- No rewrite of facts or ancestor IDs. Only the 001–009 public schema is targeted.
DO $$
BEGIN
    IF current_schema IS DISTINCT FROM 'public'
       OR current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION '010 requires public and READ COMMITTED';
    END IF;
END $$;
LOCK TABLE public.alerts, public.equipment_runs, public.greenhouses, public.zones,
    public.equipment, public.plantings, public.sensors, public.sensor_readings,
    public.resource_movements IN SHARE ROW EXCLUSIVE MODE NOWAIT;

-- Cold path: installation or direct changes to an ancestor link (not names, status, area or mode).
CREATE FUNCTION public.check_scope_history() RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp SET row_security = off AS $$
DECLARE bad record;
BEGIN
    SELECT * INTO bad FROM (
        SELECT 'alerts.farm_id' AS invariant, a.id AS row_id, a.zone_id AS link_id,
               a.farm_id AS actual_id, g.farm_id AS expected_id
        FROM alerts a LEFT JOIN zones z ON z.id = a.zone_id
        LEFT JOIN greenhouses g ON g.id = z.greenhouse_id
        WHERE a.zone_id IS NOT NULL AND a.farm_id IS DISTINCT FROM g.farm_id
        UNION ALL
        SELECT 'equipment_runs.zone_id', r.id, r.planting_id, e.zone_id, p.zone_id
        FROM equipment_runs r LEFT JOIN equipment e ON e.id = r.equipment_id
        LEFT JOIN plantings p ON p.id = r.planting_id
        WHERE e.zone_id IS NULL OR e.zone_id IS DISTINCT FROM p.zone_id
        UNION ALL
        SELECT 'sensor_readings.zone_id', s.id, s.planting_id, d.zone_id, p.zone_id
        FROM sensor_readings s LEFT JOIN sensors d ON d.id = s.sensor_id
        LEFT JOIN plantings p ON p.id = s.planting_id
        WHERE s.planting_id IS NOT NULL AND (d.zone_id IS NULL OR d.zone_id IS DISTINCT FROM p.zone_id)
        UNION ALL
        SELECT 'resource_movements.farm_id', m.id, m.run_id, m.farm_id, g.farm_id
        FROM resource_movements m LEFT JOIN equipment_runs r ON r.id = m.run_id
        LEFT JOIN equipment e ON e.id = r.equipment_id LEFT JOIN zones z ON z.id = e.zone_id
        LEFT JOIN greenhouses g ON g.id = z.greenhouse_id
        WHERE m.direction = 'USE' AND m.farm_id IS DISTINCT FROM g.farm_id
        UNION ALL
        SELECT 'resource_movements.pump', m.id, m.run_id, e.id, NULL::bigint
        FROM resource_movements m LEFT JOIN equipment_runs r ON r.id = m.run_id
        LEFT JOIN equipment e ON e.id = r.equipment_id
        WHERE m.kind = 'WATER_L' AND m.direction = 'USE' AND e.kind IS DISTINCT FROM 'PUMP'
    ) AS violations LIMIT 1;
    IF FOUND THEN
        RAISE check_violation USING
            MESSAGE = format('Scope mismatch: %s row_id=%s link_id=%s', bad.invariant, bad.row_id, bad.link_id),
            HINT = 'Run sql/checks/preflight_010.sql. Do not repair implicitly.';
    END IF;
END $$;

SELECT public.check_scope_history();

-- Normal path. Hold parent rows to reject an obsolete REPEATABLE READ snapshot.
-- Missing references are still checked by the existing foreign keys.
CREATE FUNCTION public.guard_scope_link() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp SET row_security = off AS $$
DECLARE valid boolean;
BEGIN
    IF TG_TABLE_NAME = 'alerts' THEN
        SELECT g.farm_id = NEW.farm_id INTO valid
        FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
        WHERE z.id = NEW.zone_id FOR SHARE OF z, g;
    ELSIF TG_TABLE_NAME = 'equipment_runs' THEN
        SELECT e.zone_id = p.zone_id INTO valid
        FROM equipment e CROSS JOIN plantings p
        WHERE e.id = NEW.equipment_id AND p.id = NEW.planting_id FOR SHARE OF e, p;
    ELSIF TG_TABLE_NAME = 'resource_movements' THEN
        -- 003 already validates this INSERT; lock the versions used under fixed snapshots.
        PERFORM 1 FROM equipment_runs r JOIN equipment e ON e.id = r.equipment_id
            JOIN zones z ON z.id = e.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id
            WHERE r.id = NEW.run_id FOR SHARE OF r, e, z, g;
        RETURN NULL;
    ELSE
        -- 002 already validates readings.
        PERFORM 1 FROM sensors d CROSS JOIN plantings p
            WHERE d.id = NEW.sensor_id AND p.id = NEW.planting_id FOR SHARE OF d, p;
        RETURN NULL;
    END IF;
    IF valid IS FALSE THEN
        RAISE check_violation USING MESSAGE = format('Scope mismatch: %s row_id=%s', TG_TABLE_NAME, NEW.id);
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER alert_scope AFTER INSERT OR UPDATE OF farm_id, zone_id ON public.alerts
FOR EACH ROW WHEN (NEW.zone_id IS NOT NULL) EXECUTE FUNCTION public.guard_scope_link();
CREATE TRIGGER run_scope AFTER INSERT OR UPDATE OF equipment_id, planting_id ON public.equipment_runs
FOR EACH ROW EXECUTE FUNCTION public.guard_scope_link();
CREATE TRIGGER movement_scope_snapshot AFTER INSERT ON public.resource_movements
FOR EACH ROW WHEN (NEW.run_id IS NOT NULL AND current_setting('transaction_isolation') IN ('repeatable read','serializable'))
EXECUTE FUNCTION public.guard_scope_link();
CREATE TRIGGER reading_scope_snapshot AFTER INSERT OR UPDATE ON public.sensor_readings
FOR EACH ROW WHEN (NEW.planting_id IS NOT NULL AND current_setting('transaction_isolation') IN ('repeatable read','serializable'))
EXECUTE FUNCTION public.guard_scope_link();

-- A parent row lock alone cannot make newly committed children visible in an old snapshot.
-- Reject fixed snapshots for direct link transfers. Serialize just this rare administrative
-- operation against all writers, then re-read the graph in a fresh READ COMMITTED command.
CREATE FUNCTION public.guard_scope_transfer() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE serialization_failure USING MESSAGE = 'Scope transfer requires READ COMMITTED in a quiet maintenance window';
    END IF;
    LOCK TABLE alerts, equipment_runs, greenhouses, zones, equipment, plantings,
        sensors, sensor_readings, resource_movements IN SHARE ROW EXCLUSIVE MODE NOWAIT;
    PERFORM check_scope_history();
    RETURN NULL;
END $$;

CREATE TRIGGER greenhouse_transfer AFTER UPDATE OF farm_id ON public.greenhouses
FOR EACH ROW WHEN (OLD.farm_id IS DISTINCT FROM NEW.farm_id) EXECUTE FUNCTION public.guard_scope_transfer();
CREATE TRIGGER zone_transfer AFTER UPDATE OF greenhouse_id ON public.zones
FOR EACH ROW WHEN (OLD.greenhouse_id IS DISTINCT FROM NEW.greenhouse_id) EXECUTE FUNCTION public.guard_scope_transfer();
CREATE TRIGGER equipment_transfer AFTER UPDATE OF zone_id, kind ON public.equipment
FOR EACH ROW WHEN ((OLD.zone_id, OLD.kind) IS DISTINCT FROM (NEW.zone_id, NEW.kind))
EXECUTE FUNCTION public.guard_scope_transfer();
CREATE TRIGGER planting_transfer AFTER UPDATE OF zone_id ON public.plantings
FOR EACH ROW WHEN (OLD.zone_id IS DISTINCT FROM NEW.zone_id) EXECUTE FUNCTION public.guard_scope_transfer();
CREATE TRIGGER sensor_transfer AFTER UPDATE OF zone_id ON public.sensors
FOR EACH ROW WHEN (OLD.zone_id IS DISTINCT FROM NEW.zone_id) EXECUTE FUNCTION public.guard_scope_transfer();
CREATE TRIGGER run_transfer AFTER UPDATE OF equipment_id ON public.equipment_runs
FOR EACH ROW WHEN (OLD.equipment_id IS DISTINCT FROM NEW.equipment_id) EXECUTE FUNCTION public.guard_scope_transfer();
