CREATE TABLE farms (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    water_price_per_l numeric(16,4) NOT NULL CHECK (water_price_per_l >= 0),
    energy_price_per_kwh numeric(16,4) NOT NULL CHECK (energy_price_per_kwh >= 0)
);

CREATE TABLE greenhouses (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    farm_id bigint NOT NULL REFERENCES farms,
    name text NOT NULL,
    UNIQUE (farm_id, name)
);

CREATE TABLE zones (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    greenhouse_id bigint NOT NULL REFERENCES greenhouses,
    name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 100),
    area_m2 numeric(14,4) NOT NULL CHECK (area_m2 > 0),
    UNIQUE (greenhouse_id, name)
);

CREATE TABLE crops (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 100),
    growth_days integer NOT NULL CHECK (growth_days > 0),
    yield_kg_m2 numeric(14,4) NOT NULL CHECK (yield_kg_m2 > 0),
    moisture_min numeric(14,4) NOT NULL,
    moisture_target numeric(14,4) NOT NULL,
    moisture_max numeric(14,4) NOT NULL,
    temp_min numeric(14,4) NOT NULL,
    temp_target numeric(14,4) NOT NULL,
    temp_max numeric(14,4) NOT NULL,
    CHECK (0 <= moisture_min AND moisture_min < moisture_target AND moisture_target < moisture_max AND moisture_max <= 100),
    CHECK (temp_min < temp_target AND temp_target < temp_max)
);

CREATE TABLE plantings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    zone_id bigint NOT NULL REFERENCES zones,
    crop_id bigint NOT NULL REFERENCES crops,
    quantity integer NOT NULL CHECK (quantity > 0),
    planted_at timestamptz NOT NULL,
    expected_at timestamptz NOT NULL CHECK (expected_at > planted_at),
    finished_at timestamptz,
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'FINISHED')),
    expected_kg numeric(14,4) NOT NULL CHECK (expected_kg > 0),
    area_m2_snapshot numeric(14,4) NOT NULL CHECK (area_m2_snapshot > 0),
    moisture_min numeric(14,4) NOT NULL,
    moisture_target numeric(14,4) NOT NULL,
    moisture_max numeric(14,4) NOT NULL,
    temp_min numeric(14,4) NOT NULL,
    temp_target numeric(14,4) NOT NULL,
    temp_max numeric(14,4) NOT NULL,
    CHECK (0 <= moisture_min AND moisture_min < moisture_target AND moisture_target < moisture_max AND moisture_max <= 100),
    CHECK (temp_min < temp_target AND temp_target < temp_max),
    CHECK ((status = 'ACTIVE' AND finished_at IS NULL)
        OR (status = 'FINISHED' AND finished_at IS NOT NULL AND finished_at >= planted_at))
);

CREATE TABLE zone_state (
    zone_id bigint PRIMARY KEY REFERENCES zones ON DELETE CASCADE,
    temperature_c numeric(14,4) NOT NULL DEFAULT 24 CHECK (temperature_c BETWEEN -20 AND 60),
    moisture_pct numeric(14,4) NOT NULL DEFAULT 65 CHECK (moisture_pct BETWEEN 0 AND 100),
    scenario text NOT NULL DEFAULT 'NORMAL' CHECK (scenario IN ('NORMAL', 'DRY', 'HOT', 'SENSOR_OFFLINE')),
    scenario_applied text NOT NULL DEFAULT 'NORMAL' CHECK (scenario_applied IN ('NORMAL', 'DRY', 'HOT', 'SENSOR_OFFLINE'))
);

CREATE TABLE sensors (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    zone_id bigint NOT NULL REFERENCES zones ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('TEMP', 'MOISTURE')),
    status text NOT NULL DEFAULT 'ONLINE' CHECK (status IN ('ONLINE', 'OFFLINE')),
    UNIQUE (zone_id, kind)
);

CREATE TABLE sensor_readings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sensor_id bigint NOT NULL REFERENCES sensors,
    planting_id bigint REFERENCES plantings,
    measured_at timestamptz NOT NULL,
    value numeric(14,4) NOT NULL,
    UNIQUE (sensor_id, measured_at)
);

CREATE TABLE equipment (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    zone_id bigint NOT NULL REFERENCES zones ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('PUMP', 'FAN')),
    mode text NOT NULL DEFAULT 'AUTO' CHECK (mode IN ('AUTO', 'MANUAL')),
    manual_requested boolean NOT NULL DEFAULT false CHECK (mode = 'MANUAL' OR NOT manual_requested),
    power_kw numeric(14,4) NOT NULL CHECK (power_kw >= 0),
    flow_l_min numeric(14,4) NOT NULL,
    CHECK ((kind = 'PUMP' AND flow_l_min > 0) OR (kind = 'FAN' AND flow_l_min = 0)),
    UNIQUE (zone_id, kind)
);

CREATE TABLE equipment_runs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    equipment_id bigint NOT NULL REFERENCES equipment,
    planting_id bigint NOT NULL REFERENCES plantings,
    mode text NOT NULL CHECK (mode IN ('AUTO', 'MANUAL')),
    started_at timestamptz NOT NULL,
    ended_at timestamptz,
    start_reason text NOT NULL,
    end_reason text,
    CHECK ((ended_at IS NULL AND end_reason IS NULL)
        OR (ended_at IS NOT NULL AND ended_at >= started_at AND end_reason IS NOT NULL))
);

CREATE TABLE resource_balances (
    farm_id bigint PRIMARY KEY REFERENCES farms,
    water_l numeric(14,4) NOT NULL DEFAULT 0 CHECK (water_l >= 0)
);

CREATE TABLE resource_movements (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    farm_id bigint NOT NULL REFERENCES farms,
    run_id bigint REFERENCES equipment_runs,
    kind text NOT NULL CHECK (kind IN ('WATER_L', 'ENERGY_KWH')),
    direction text NOT NULL CHECK (direction IN ('REFILL', 'USE')),
    quantity numeric(14,4) NOT NULL CHECK (quantity > 0),
    unit_price numeric(16,4) NOT NULL CHECK (unit_price >= 0),
    occurred_at timestamptz NOT NULL,
    operation_key text NOT NULL UNIQUE,
    CHECK ((direction = 'REFILL' AND kind = 'WATER_L' AND run_id IS NULL)
        OR (direction = 'USE' AND run_id IS NOT NULL))
);

CREATE TABLE alerts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    farm_id bigint NOT NULL REFERENCES farms,
    zone_id bigint REFERENCES zones,
    code text NOT NULL CHECK (code IN ('WATER_EMPTY', 'SENSOR_OFFLINE_MOISTURE', 'SENSOR_OFFLINE_TEMP', 'LOW_MOISTURE', 'HIGH_TEMP')),
    severity text NOT NULL CHECK (severity IN ('WARNING', 'CRITICAL')),
    status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
    opened_at timestamptz NOT NULL,
    acknowledged_at timestamptz CHECK (acknowledged_at >= opened_at),
    resolved_at timestamptz CHECK (resolved_at >= opened_at AND (acknowledged_at IS NULL OR resolved_at >= acknowledged_at)),
    CHECK ((zone_id IS NULL) = (code = 'WATER_EMPTY')),
    CHECK ((status = 'OPEN' AND acknowledged_at IS NULL AND resolved_at IS NULL)
        OR (status = 'ACKNOWLEDGED' AND acknowledged_at IS NOT NULL AND resolved_at IS NULL)
        OR (status = 'RESOLVED' AND resolved_at IS NOT NULL))
);

CREATE TABLE harvests (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    planting_id bigint NOT NULL REFERENCES plantings,
    harvested_at timestamptz NOT NULL,
    total_kg numeric(14,4) NOT NULL CHECK (total_kg > 0),
    waste_kg numeric(14,4) NOT NULL CHECK (waste_kg BETWEEN 0 AND total_kg)
);

CREATE TABLE simulation_state (
    farm_id bigint PRIMARY KEY REFERENCES farms,
    simulated_at timestamptz NOT NULL,
    mode text NOT NULL DEFAULT 'PAUSED' CHECK (mode IN ('PAUSED', 'RUNNING')),
    pending_step boolean NOT NULL DEFAULT false CHECK (mode = 'PAUSED' OR NOT pending_step),
    seed bigint NOT NULL,
    tick_no bigint NOT NULL DEFAULT 0 CHECK (tick_no >= 0),
    heartbeat_at timestamptz
);
