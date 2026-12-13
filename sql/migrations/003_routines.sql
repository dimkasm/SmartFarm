CREATE FUNCTION apply_resource_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.direction = 'USE' AND NOT EXISTS (
        SELECT FROM equipment_runs r JOIN equipment e ON e.id = r.equipment_id
        JOIN zones z ON z.id = e.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id
        WHERE r.id = NEW.run_id AND g.farm_id = NEW.farm_id
        AND (NEW.kind = 'ENERGY_KWH' OR e.kind = 'PUMP')
    ) THEN
        RAISE check_violation USING MESSAGE = 'Resource run belongs to another scope';
    END IF;
    IF NEW.kind = 'WATER_L' THEN
        UPDATE resource_balances SET water_l = water_l +
            CASE NEW.direction WHEN 'REFILL' THEN NEW.quantity ELSE -NEW.quantity END
        WHERE farm_id = NEW.farm_id;
        IF NOT FOUND THEN
            RAISE foreign_key_violation USING MESSAGE = 'Resource balance missing';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER trg_apply_resource_movement BEFORE INSERT ON resource_movements
FOR EACH ROW EXECUTE FUNCTION apply_resource_movement();

CREATE FUNCTION reject_ledger_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE check_violation USING MESSAGE = 'Resource ledger is immutable';
END $$;

CREATE TRIGGER trg_immutable_ledger BEFORE UPDATE OR DELETE ON resource_movements
FOR EACH ROW EXECUTE FUNCTION reject_ledger_change();

CREATE PROCEDURE refill_water(p_farm_id bigint, p_quantity numeric, p_operation_key text, p_at timestamptz)
LANGUAGE plpgsql AS $$
DECLARE existing resource_movements%ROWTYPE;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE check_violation USING MESSAGE = 'Positive quantity required';
    END IF;
    SELECT * INTO existing FROM resource_movements WHERE operation_key = p_operation_key;
    IF FOUND THEN
        IF existing.farm_id <> p_farm_id OR existing.quantity <> p_quantity
           OR existing.kind <> 'WATER_L' OR existing.direction <> 'REFILL' THEN
            RAISE SQLSTATE 'SF001' USING MESSAGE = 'Operation key conflict';
        END IF;
        RETURN;
    END IF;
    INSERT INTO resource_movements (farm_id, kind, direction, quantity, unit_price, occurred_at, operation_key)
        SELECT id, 'WATER_L', 'REFILL', p_quantity, water_price_per_l, p_at, p_operation_key
        FROM farms WHERE id = p_farm_id;
    IF NOT FOUND THEN
        RAISE foreign_key_violation USING MESSAGE = 'Farm missing';
    END IF;
END $$;

CREATE FUNCTION consume_water(p_farm_id bigint, p_run_id bigint, p_requested numeric, p_key text, p_at timestamptz)
RETURNS numeric LANGUAGE plpgsql AS $$
DECLARE actual numeric;
DECLARE existing resource_movements%ROWTYPE;
BEGIN
    IF p_requested IS NULL OR p_requested <= 0 OR NOT EXISTS (
        SELECT FROM equipment_runs r JOIN equipment e ON e.id = r.equipment_id
        JOIN zones z ON z.id = e.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id
        WHERE r.id = p_run_id AND g.farm_id = p_farm_id AND e.kind = 'PUMP'
    ) THEN
        RAISE check_violation USING MESSAGE = 'Invalid water request';
    END IF;
    SELECT * INTO existing FROM resource_movements WHERE operation_key = p_key;
    IF FOUND THEN
        IF existing.farm_id <> p_farm_id OR existing.run_id IS DISTINCT FROM p_run_id
           OR existing.kind <> 'WATER_L' OR existing.direction <> 'USE' THEN
            RAISE SQLSTATE 'SF001' USING MESSAGE = 'Operation key conflict';
        END IF;
        RETURN existing.quantity;
    END IF;
    SELECT least(water_l, p_requested) INTO STRICT actual
        FROM resource_balances WHERE farm_id = p_farm_id FOR UPDATE;
    IF actual > 0 THEN
        INSERT INTO resource_movements (farm_id, run_id, kind, direction, quantity, unit_price, occurred_at, operation_key)
            SELECT id, p_run_id, 'WATER_L', 'USE', actual, water_price_per_l, p_at, p_key
            FROM farms WHERE id = p_farm_id;
    END IF;
    RETURN actual;
END $$;
