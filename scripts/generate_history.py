import argparse
import os

import psycopg
from psycopg.conninfo import conninfo_to_dict

HISTORY = """
INSERT INTO sensor_readings (sensor_id, planting_id, measured_at, value)
SELECT s.id, p.id, ss.simulated_at + n * interval '5 minutes',
       CASE s.kind WHEN 'TEMP' THEN 20 + n %% 10 ELSE 40 + n %% 24 END
FROM sensors s JOIN zones z ON z.id = s.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id
JOIN simulation_state ss ON ss.farm_id = g.farm_id
LEFT JOIN plantings p ON p.zone_id = s.zone_id AND p.status = 'ACTIVE'
CROSS JOIN generate_series(1, %s) AS n
ON CONFLICT (sensor_id, measured_at) DO NOTHING
"""


def main():
    parser = argparse.ArgumentParser(description="Generate history in a dedicated seeded test database.")
    parser.add_argument("--steps", type=int, default=6250)
    args = parser.parse_args()
    dsn = os.environ.get("TEST_DATABASE_URL")
    if not dsn or not conninfo_to_dict(dsn).get("dbname", "").endswith("_test"):
        parser.error("Set TEST_DATABASE_URL to a database ending in _test.")
    if args.steps < 1:
        parser.error("--steps must be positive.")
    with psycopg.connect(dsn) as db:
        inserted = db.execute(HISTORY, (args.steps,)).rowcount
        total = db.execute("SELECT count(*) FROM sensor_readings").fetchone()[0]
        print(f"Inserted: {inserted}. Total readings: {total}.")


if __name__ == "__main__":
    main()
