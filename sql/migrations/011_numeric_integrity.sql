-- Run via scripts.migrate. Validation and the migration marker share its transaction.
-- Apply after the multifarm 007–009 and DB-11 010. The older 007_numeric_nan
-- may also be present. Keep its validated checks when their definitions match.
DO $guard$
DECLARE
    spec record;
    existing record;
BEGIN
    IF current_schema IS DISTINCT FROM 'public' THEN
        RAISE EXCEPTION '011 requires the public schema';
    END IF;
    IF (
        SELECT count(*) FROM public.schema_migrations
        WHERE name IN ('007_greenhouse_layout.sql', '008_crop_types.sql',
                       '009_farms.sql', '010_scope_integrity.sql')
    ) <> 4 OR NOT EXISTS (
        SELECT FROM pg_attribute
        WHERE attrelid = 'public.greenhouses'::regclass AND attname = 'area_m2'
          AND NOT attisdropped AND NOT attnotnull
          AND format_type(atttypid, atttypmod) = 'numeric(14,4)'
    ) THEN
        RAISE EXCEPTION '011 requires multifarm 007–009 and DB-11 010 with nullable greenhouses.area_m2';
    END IF;

    -- Accept only the known 003/007 routine bodies and their original execution
    -- attributes. CREATE OR REPLACE retains ownership and grants.
    FOR spec IN
        SELECT * FROM (VALUES
            ('public.refill_water(bigint,numeric,text,timestamptz)'::regprocedure,
             'p', ARRAY['b3dd66107a890b6aa8856ac32f0b9fca']),
            ('public.consume_water(bigint,bigint,numeric,text,timestamptz)'::regprocedure,
             'f', ARRAY['dcac1c621f449ee054a098d41cbe5410', '5c4cd6da9ce0770a859748f1c99aff3f'])
        ) AS routines(signature, kind, body_hashes)
    LOOP
        IF NOT EXISTS (
            SELECT FROM pg_proc
            WHERE oid = spec.signature AND prokind::text = spec.kind
              AND prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
              AND md5(prosrc) = ANY (spec.body_hashes)
              AND NOT prosecdef AND NOT proisstrict AND NOT proleakproof AND NOT proretset
              AND provolatile = 'v' AND proparallel = 'u' AND proconfig IS NULL
              AND pronargdefaults = 0 AND provariadic = 0 AND prosupport = 0 AND procost = 100
        ) THEN
            RAISE EXCEPTION '011: unexpected routine definition for %', spec.signature;
        END IF;
    END LOOP;

    FOR spec IN
        SELECT * FROM (VALUES
            ('public.farms'::regclass, 'ck_farms_no_nan',
             $check$CHECK (((water_price_per_l <> 'NaN'::numeric) AND (energy_price_per_kwh <> 'NaN'::numeric)))$check$),
            ('public.greenhouses'::regclass, 'ck_greenhouses_no_nan',
             $check$CHECK ((area_m2 <> 'NaN'::numeric))$check$),
            ('public.zones'::regclass, 'ck_zones_no_nan',
             $check$CHECK ((area_m2 <> 'NaN'::numeric))$check$),
            ('public.crops'::regclass, 'ck_crops_no_nan',
             $check$CHECK (((yield_kg_m2 <> 'NaN'::numeric) AND (temp_max <> 'NaN'::numeric)))$check$),
            ('public.plantings'::regclass, 'ck_plantings_no_nan',
             $check$CHECK (((expected_kg <> 'NaN'::numeric) AND (area_m2_snapshot <> 'NaN'::numeric) AND (temp_max <> 'NaN'::numeric)))$check$),
            ('public.equipment'::regclass, 'ck_equipment_no_nan',
             $check$CHECK (((power_kw <> 'NaN'::numeric) AND (flow_l_min <> 'NaN'::numeric)))$check$),
            ('public.resource_balances'::regclass, 'ck_resource_balances_no_nan',
             $check$CHECK ((water_l <> 'NaN'::numeric))$check$),
            ('public.resource_movements'::regclass, 'ck_resource_movements_no_nan',
             $check$CHECK (((quantity <> 'NaN'::numeric) AND (unit_price <> 'NaN'::numeric)))$check$),
            ('public.harvests'::regclass, 'ck_harvests_no_nan',
             $check$CHECK (((total_kg <> 'NaN'::numeric) AND (waste_kg <> 'NaN'::numeric)))$check$)
        ) AS checks(table_name, constraint_name, definition)
    LOOP
        SELECT contype, convalidated, connoinherit, pg_get_constraintdef(oid) AS definition
        INTO existing
        FROM pg_constraint
        WHERE conrelid = spec.table_name AND conname = spec.constraint_name;

        IF NOT FOUND THEN
            EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s',
                           spec.table_name, spec.constraint_name, spec.definition);
        ELSIF existing.contype <> 'c' OR NOT existing.convalidated OR existing.connoinherit
            OR existing.definition <> spec.definition THEN
            RAISE EXCEPTION '011: conflicting constraint %.%', spec.table_name, spec.constraint_name;
        END IF;
    END LOOP;
EXCEPTION WHEN check_violation THEN
    RAISE check_violation USING
        MESSAGE = '011: existing numeric NaN. ' || SQLERRM,
        HINT = 'Run sql/checks/preflight_011.sql and review the reported rows before retrying.';
END
$guard$;

-- PostgreSQL orders numeric NaN above +Infinity; both fail this upper bound.
-- Validate before the idempotency lookup and before LEAST can cap a request.
CREATE OR REPLACE PROCEDURE public.refill_water(p_farm_id bigint, p_quantity numeric, p_operation_key text, p_at timestamptz)
LANGUAGE plpgsql AS $$
DECLARE existing resource_movements%ROWTYPE;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 OR p_quantity >= 'Infinity'::numeric THEN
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

CREATE OR REPLACE FUNCTION public.consume_water(p_farm_id bigint, p_run_id bigint, p_requested numeric, p_key text, p_at timestamptz)
RETURNS numeric LANGUAGE plpgsql AS $$
DECLARE actual numeric;
DECLARE existing resource_movements%ROWTYPE;
BEGIN
    IF p_requested IS NULL OR p_requested <= 0 OR p_requested >= 'Infinity'::numeric
       OR NOT EXISTS (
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
