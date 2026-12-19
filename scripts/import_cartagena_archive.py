"""Load the complete normalized Cartagena archive using PostgreSQL COPY."""

import argparse
from datetime import datetime
import os
from pathlib import Path
import sys

import psycopg
from psycopg import sql

SOURCE_KEY = "cartagena_comp0"
EXPECTED_ROWS = 1_046_878
FIRST_READING = datetime(2024, 3, 6, 17, 51)
LAST_READING = datetime(2026, 3, 3, 17, 48)
SIGNALS = (
    "vapor_pressure_deficit_kpa",
    "air_water_deficit_g_m3",
    "absolute_air_humidity_g_m3",
    "relative_air_humidity_pct",
    "wet_bulb_temperature_0_c",
    "air_temperature_0_c",
    "wet_bulb_temperature_1_c",
    "circulation_fan_signal",
    "ventilation_setpoint_c",
    "window_0_position_pct",
    "window_1_position_pct",
    "window_2_position_pct",
    "air_temperature_1_c",
)
COLUMNS = ("recorded_at", *SIGNALS)
COLUMN_LIST = sql.SQL(", ").join(map(sql.Identifier, COLUMNS))


def qualified_columns(alias, names):
    return sql.SQL(", ").join(sql.Identifier(alias, name) for name in names)


def load_stage(db, source_dsn, csv_path):
    copy_in = sql.SQL(
        r"COPY pg_temp.cartagena_stage ({}) FROM STDIN (FORMAT csv, HEADER MATCH, NULL E'\\N')"
    ).format(COLUMN_LIST)

    with db.cursor().copy(copy_in) as upload:
        if csv_path is not None:
            with csv_path.open("rb") as source_file:
                for block in iter(lambda: source_file.read(1024 * 1024), b""):
                    upload.write(block)
        else:
            copy_out = sql.SQL(
                r"COPY (SELECT {} FROM lab.cartagena_measurements) "
                r"TO STDOUT (FORMAT csv, HEADER, NULL E'\\N')"
            ).format(COLUMN_LIST)
            with psycopg.connect(source_dsn) as source:
                source.read_only = True
                source.execute("SET LOCAL DateStyle TO 'ISO, YMD'")
                with source.cursor().copy(copy_out) as download:
                    for block in download:
                        upload.write(block)


def import_archive(destination_dsn, source_dsn, csv_path):
    with psycopg.connect(destination_dsn) as db:
        db.isolation_level = psycopg.IsolationLevel.READ_COMMITTED
        if db.execute("SELECT current_database()").fetchone()[0] == "smartfarm_lab":
            raise ValueError("smartfarm_lab is the source database. Choose a separate destination.")

        db.execute("SET LOCAL DateStyle TO 'ISO, YMD'")
        db.execute(
            sql.SQL("""
                CREATE TEMP TABLE cartagena_stage ON COMMIT DROP AS
                SELECT {} FROM archive.climate_measurements WITH NO DATA
            """).format(COLUMN_LIST)
        )
        load_stage(db, source_dsn, csv_path)
        db.execute("ALTER TABLE pg_temp.cartagena_stage ADD PRIMARY KEY (recorded_at)")
        db.execute("ANALYZE pg_temp.cartagena_stage")
        rows, first, last, off_minute = db.execute("""
            SELECT count(*), min(recorded_at), max(recorded_at),
                   count(*) FILTER (WHERE recorded_at <> date_trunc('minute', recorded_at))
            FROM pg_temp.cartagena_stage
        """).fetchone()
        if (rows, first, last, off_minute) != (EXPECTED_ROWS, FIRST_READING, LAST_READING, 0):
            raise ValueError(
                f"Unexpected Cartagena archive: {rows} rows, {first} to {last}, "
                f"{off_minute} timestamps off the minute grid."
            )

        # Readers can continue. Serialize the comparison and insert with other writers.
        db.execute("LOCK TABLE archive.climate_measurements IN SHARE ROW EXCLUSIVE MODE")
        conflict = db.execute(
            sql.SQL("""
                SELECT staged.recorded_at
                FROM pg_temp.cartagena_stage AS staged
                JOIN archive.climate_measurements AS stored USING (recorded_at)
                WHERE stored.source_key = %s AND ROW({}) IS DISTINCT FROM ROW({})
                LIMIT 1
            """).format(qualified_columns("staged", SIGNALS), qualified_columns("stored", SIGNALS)),
            (SOURCE_KEY,),
        ).fetchone()
        if conflict is not None:
            raise ValueError(f"Existing measurements differ at {conflict[0].isoformat()}. Import rolled back.")

        inserted = db.execute(
            sql.SQL("""
                INSERT INTO archive.climate_measurements (source_key, {})
                SELECT %s, {}
                FROM pg_temp.cartagena_stage AS staged
                WHERE NOT EXISTS (
                    SELECT 1
                    FROM archive.climate_measurements AS stored
                    WHERE stored.source_key = %s AND stored.recorded_at = staged.recorded_at
                )
                ORDER BY staged.recorded_at
            """).format(COLUMN_LIST, qualified_columns("staged", COLUMNS)),
            (SOURCE_KEY, SOURCE_KEY),
        ).rowcount
        total = db.execute(
            "SELECT count(*) FROM archive.climate_measurements WHERE source_key = %s",
            (SOURCE_KEY,),
        ).fetchone()[0]
        if total != EXPECTED_ROWS:
            raise ValueError(f"Destination contains unexpected Cartagena rows ({total} total). Import rolled back.")
        if inserted:
            db.execute("ANALYZE archive.climate_measurements")

    return rows, inserted


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", type=Path, help="Local normalized PostgreSQL COPY CSV")
    args = parser.parse_args()
    destination_dsn = os.getenv("CARTAGENA_DEST_DSN")
    source_dsn = os.getenv("CARTAGENA_SOURCE_DSN")
    if not destination_dsn:
        parser.error("Set CARTAGENA_DEST_DSN.")
    if bool(source_dsn) == (args.csv is not None):
        parser.error("Set CARTAGENA_SOURCE_DSN or pass --csv, using exactly one source.")

    try:
        rows, inserted = import_archive(destination_dsn, source_dsn, args.csv)
    except psycopg.Error as error:
        print(f"Import failed: {error.diag.message_primary or type(error).__name__}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as error:
        print(f"Import failed: {error}", file=sys.stderr)
        return 1

    print(f"{SOURCE_KEY}: scanned={rows} inserted={inserted} unchanged={rows - inserted}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
