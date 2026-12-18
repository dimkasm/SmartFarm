CREATE UNIQUE INDEX uq_farm_name ON farms (lower(btrim(name)));

ALTER TABLE farms ALTER COLUMN water_price_per_l SET DEFAULT 0.1;
ALTER TABLE farms ALTER COLUMN energy_price_per_kwh SET DEFAULT 5;
ALTER TABLE simulation_state ALTER COLUMN simulated_at SET DEFAULT '2026-01-01T08:00:00Z';
