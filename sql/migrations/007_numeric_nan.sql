-- 9909b50: 001-006 match 42743aa byte-for-byte. Run via scripts.migrate; no data repair.
-- PG numeric NaN compares equal to itself. Use validated constraints immediately.
DO $guard$
BEGIN
    ALTER TABLE public.farms ADD CONSTRAINT ck_farms_no_nan
        CHECK (water_price_per_l <> 'NaN'::numeric AND energy_price_per_kwh <> 'NaN'::numeric);
    ALTER TABLE public.zones ADD CONSTRAINT ck_zones_no_nan
        CHECK (area_m2 <> 'NaN'::numeric);
    ALTER TABLE public.crops ADD CONSTRAINT ck_crops_no_nan
        CHECK (yield_kg_m2 <> 'NaN'::numeric AND temp_max <> 'NaN'::numeric);
    ALTER TABLE public.plantings ADD CONSTRAINT ck_plantings_no_nan
        CHECK (expected_kg <> 'NaN'::numeric AND area_m2_snapshot <> 'NaN'::numeric AND temp_max <> 'NaN'::numeric);
    ALTER TABLE public.equipment ADD CONSTRAINT ck_equipment_no_nan
        CHECK (power_kw <> 'NaN'::numeric AND flow_l_min <> 'NaN'::numeric);
    ALTER TABLE public.resource_balances ADD CONSTRAINT ck_resource_balances_no_nan
        CHECK (water_l <> 'NaN'::numeric);
    ALTER TABLE public.resource_movements ADD CONSTRAINT ck_resource_movements_no_nan
        CHECK (quantity <> 'NaN'::numeric AND unit_price <> 'NaN'::numeric);
    ALTER TABLE public.harvests ADD CONSTRAINT ck_harvests_no_nan
        CHECK (total_kg <> 'NaN'::numeric AND waste_kg <> 'NaN'::numeric);
EXCEPTION WHEN check_violation THEN
    RAISE check_violation USING
        MESSAGE = '007: existing numeric NaN; migration refused. ' || SQLERRM,
        HINT = 'Run audit_nan.sql read-only. Review the affected data before retrying.';
END;
$guard$;

-- Same signature and body as 003, except the NaN check before key lookup / LEAST.
-- A column check alone cannot stop LEAST(finite_balance, NaN) returning the balance.
CREATE OR REPLACE FUNCTION public.consume_water(p_farm_id bigint, p_run_id bigint, p_requested numeric, p_key text, p_at timestamptz)
RETURNS numeric LANGUAGE plpgsql AS $$
DECLARE actual numeric;
DECLARE existing resource_movements%ROWTYPE;
BEGIN
    IF p_requested IS NULL OR p_requested <= 0 OR p_requested = 'NaN'::numeric OR NOT EXISTS (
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
