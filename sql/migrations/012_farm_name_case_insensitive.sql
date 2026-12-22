DO $migration$
DECLARE
    conflicts jsonb;
BEGIN
    -- Freeze writes from the diagnostic through the index replacement.
    -- Take the lock needed by DROP INDEX before any scan to avoid a lock upgrade.
    LOCK TABLE public.farms IN ACCESS EXCLUSIVE MODE;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_index
        WHERE indexrelid = pg_catalog.to_regclass('public.uq_farm_name')
          AND indrelid = 'public.farms'::regclass
          AND indisunique
          AND indisvalid
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'Migration 012 requires the unique farm-name index from 009_farms.sql.',
            HINT = 'Integrate and apply 009_farms.sql before migration 012.';
    END IF;

    CREATE COLLATION IF NOT EXISTS public.smartfarm_farm_name_ci (
        provider = icu,
        locale = 'und-u-ks-level2',
        deterministic = false
    );

    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_collation AS c
        WHERE oid = 'public.smartfarm_farm_name_ci'::regcollation
          AND collprovider = 'i'
          AND NOT collisdeterministic
          -- PostgreSQL 17 renamed colliculocale to colllocale.
          AND coalesce(to_jsonb(c)->>'colllocale', to_jsonb(c)->>'colliculocale') = 'und-u-ks-level2'
          AND collicurules IS NULL
          AND collversion = pg_catalog.pg_collation_actual_version(oid)
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'Migration 012 found an incompatible or stale smartfarm_farm_name_ci collation.';
    END IF;

    SELECT jsonb_agg(grouped.farms ORDER BY grouped.first_id)
    INTO conflicts
    FROM (
        SELECT min(id) AS first_id,
               jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY id) AS farms
        FROM public.farms
        GROUP BY btrim(name) COLLATE public.smartfarm_farm_name_ci
        HAVING count(*) > 1
    ) AS grouped;

    IF conflicts IS NOT NULL THEN
        RAISE EXCEPTION USING
            ERRCODE = '23505',
            MESSAGE = 'Existing farm names collide under the new case-insensitive comparison.',
            DETAIL = conflicts::text,
            HINT = 'Resolve the listed farm names explicitly and rerun the migration.',
            SCHEMA = 'public',
            TABLE = 'farms',
            CONSTRAINT = 'uq_farm_name';
    END IF;

    DROP INDEX public.uq_farm_name;
    CREATE UNIQUE INDEX uq_farm_name
        ON public.farms (btrim(name) COLLATE public.smartfarm_farm_name_ci);
END;
$migration$;
