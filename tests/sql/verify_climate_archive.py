"""Run against an isolated PostgreSQL database with the archive migration applied."""

import argparse
from decimal import Decimal
import json
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[2]
REPORT_SQL = (ROOT / "sql/reports/climate_archive_report.sql").read_text()
PREPARE = f"PREPARE archive_report (text, timestamp, timestamp, text) AS {REPORT_SQL}"

FIXTURE = "archive_fixture"
ACTUAL = "cartagena_comp0"
FROM = "2025-01-01 23:50"
TO = "2025-01-02 03:00"
ACTUAL_FROM = "2024-03-06 17:51"
ACTUAL_TO = "2026-03-03 17:49"

# Known fixture values after applying source and time bounds, in timestamp order.
SIGNALS = {
    "vapor_pressure_deficit_kpa": ("kPa", (1, 3, 5, None)),
    "air_water_deficit_g_m3": ("g/m³", (2, None, 4, None)),
    "absolute_air_humidity_g_m3": ("g/m³", (3, 5, None, None)),
    "relative_air_humidity_pct": ("%", (70, None, 90, None)),
    "wet_bulb_temperature_0_c": ("°C", (10, None, 12, None)),
    "air_temperature_0_c": ("°C", (20, None, 30, None)),
    "wet_bulb_temperature_1_c": ("°C", (None, None, None, None)),
    "circulation_fan_signal": ("signal", (0, Decimal("0.5"), 1, None)),
    "ventilation_setpoint_c": ("°C", (25, 27, 29, None)),
    "window_0_position_pct": ("%", (0, 50, 100, None)),
    "window_1_position_pct": ("%", (10, None, 30, None)),
    "window_2_position_pct": ("%", (20, 30, None, None)),
    "air_temperature_1_c": ("°C", (99, 101, None, None)),
}


def literal(value):
    if value is None:
        return "NULL"
    return "'" + value.replace("'", "''") + "'"


def psql(database, sql):
    result = subprocess.run(
        ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database],
        input=sql,
        text=True,
        encoding="utf-8",
        stdout=subprocess.PIPE,
        check=True,
    )
    return result.stdout.strip()


def execute(database, source, start, end, bucket, *, explain=False):
    params = ", ".join(map(literal, (source, start, end, bucket)))
    command = f"EXECUTE archive_report({params});"
    if explain:
        command = f"EXPLAIN (ANALYZE, BUFFERS, TIMING OFF) {command}"
    output = psql(
        database,
        "SET TIME ZONE 'America/New_York';\n"
        "BEGIN READ ONLY;\n"
        f"{PREPARE}\n{command}\nCOMMIT;",
    )
    if explain:
        return output
    return json.loads(output, parse_float=Decimal) if output else None


def expected_stats(values):
    observed = [value for value in values if value is not None]
    return {
        "observations": len(observed),
        "min": min(observed, default=None),
        "avg": sum(map(Decimal, observed)) / len(observed) if observed else None,
        "max": max(observed, default=None),
    }


def check_fixture(database):
    psql(database, (Path(__file__).parent / "climate_archive_fixture.sql").read_text())
    for bucket, groups in {
        "hour": [
            ("2025-01-01T23:00:00", slice(0, 2)),
            ("2025-01-02T00:00:00", slice(2, 3)),
            ("2025-01-02T02:00:00", slice(3, 4)),
        ],
        "day": [
            ("2025-01-01T00:00:00", slice(0, 2)),
            ("2025-01-02T00:00:00", slice(2, 4)),
        ],
    }.items():
        report = execute(database, FIXTURE, FROM, TO, bucket)
        assert PUBLISHED_FIXTURE_FIELDS.items() <= report.items(), report.keys()
        assert report["bucket"] == bucket
        assert report["metrics"].keys() == report["series"].keys() == SIGNALS.keys()
        for signal, (unit, values) in SIGNALS.items():
            stats = expected_stats(values)
            assert report["metrics"][signal] == {
                **stats,
                "unit": unit,
                "missing": 4 - stats["observations"],
                "coverage_pct": 25 * stats["observations"],
            }, signal
            assert report["series"][signal] == [
                {"bucket_start": timestamp, **expected_stats(values[subset])}
                for timestamp, subset in groups
            ], signal
        print(f"PASS fixture {bucket}: 13 metrics, boundaries, source isolation, NULLs and fan states")

    for start, end in [(FROM, FROM), ("2025-01-03", "2025-01-04")]:
        report = execute(database, FIXTURE, start, end, "hour")
        assert report["rows_count"] == 0
        assert len(report["metrics"]) == len(report["series"]) == 13
        for signal, (unit, _) in SIGNALS.items():
            assert report["metrics"][signal] == {
                **expected_stats(()),
                "unit": unit,
                "missing": 0,
                "coverage_pct": None,
            }
            assert report["series"][signal] == []
    print("PASS empty range and no data in period")

    for params in [
        ("archive_absent", FROM, TO, "hour"),
        ("archive_fixture' OR TRUE --", FROM, TO, "hour"),
        (FIXTURE, TO, FROM, "hour"),
        (FIXTURE, FROM, TO, "minute"),
        (FIXTURE, FROM, TO, None),
        (FIXTURE, None, TO, "day"),
        (FIXTURE, FROM, None, "day"),
        (None, FROM, TO, "day"),
        (FIXTURE, FROM, "infinity", "day"),
    ]:
        assert execute(database, *params) is None, params
    print("PASS unknown source, invalid arguments and NULL inputs")


PUBLISHED_FIXTURE_FIELDS = {
    "source": FIXTURE,
    "site_name": "Fixture",
    "section": "0",
    "source_doi": "fixture",
    "license": "fixture",
    "timezone": None,
    "from": "2025-01-01T23:50:00",
    "to": "2025-01-02T03:00:00",
    "rows_count": 4,
}


def lab_aggregates(lab_database, start, end, bucket):
    # Independent reference, direct GROUP BY and scalar aggregates on the source.
    columns = ", ".join(
        f"count({signal}), min({signal}), avg({signal}), max({signal})"
        for signal in SIGNALS
    )
    group = f"date_trunc({literal(bucket)}, recorded_at)" if bucket else "NULL::timestamp"
    group_by = "GROUP BY 1 ORDER BY 1" if bucket else ""
    output = psql(
        lab_database,
        f"""BEGIN READ ONLY;
        SELECT {group}, count(*), {columns}
        FROM lab.cartagena_measurements
        WHERE recorded_at >= {literal(start)}::timestamp
          AND recorded_at < {literal(end)}::timestamp
        {group_by};
        COMMIT;""",
    )
    for row in output.splitlines():
        timestamp, count, *stats = row.split("|")
        by_signal = {}
        for offset, signal in enumerate(SIGNALS):
            observations, low, mean, high = stats[offset * 4 : offset * 4 + 4]
            by_signal[signal] = {
                "observations": int(observations),
                "min": Decimal(low) if low else None,
                "avg": Decimal(mean) if mean else None,
                "max": Decimal(high) if high else None,
            }
        yield timestamp.replace(" ", "T"), int(count), by_signal


def check_lab(database, lab_database):
    cases = [
        (ACTUAL_FROM, "2024-03-06 19:03", "hour", "control"),
        (ACTUAL_FROM, ACTUAL_TO, "day", "full archive"),
        (ACTUAL_FROM, ACTUAL_TO, "hour", "full archive"),
    ]
    for start, end, bucket, label in cases:
        report = execute(database, ACTUAL, start, end, bucket)
        (_, count, summary), = lab_aggregates(lab_database, start, end, None)
        assert report["rows_count"] == count
        if label == "full archive":
            assert count == 1_046_878
        for signal, expected in summary.items():
            metrics = report["metrics"][signal]
            assert all(metrics[key] == value for key, value in expected.items()), signal
            assert metrics["missing"] == count - expected["observations"], signal
            coverage = Decimal(100) * expected["observations"] / count
            assert abs(metrics["coverage_pct"] - coverage) < Decimal("1e-14"), signal
        groups = list(lab_aggregates(lab_database, start, end, bucket))
        for signal in SIGNALS:
            assert report["series"][signal] == [
                {"bucket_start": timestamp, **stats[signal]} for timestamp, _, stats in groups
            ], signal
        print(f"PASS {label} {bucket}: {count:,} rows, {len(groups):,} buckets compared with lab")

    for start, end, bucket, label in cases:
        print(f"\nEXPLAIN ANALYZE {label} {bucket}")
        print(execute(database, ACTUAL, start, end, bucket, explain=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", help="fresh, isolated database named smartfarm_arch_analytics_*")
    parser.add_argument("--lab-database", help="read-only reference database, requires a copy in the test database")
    options = parser.parse_args()
    if not options.database.startswith("smartfarm_arch_analytics_"):
        parser.error("test database name must start with smartfarm_arch_analytics_")

    print(psql(options.database, "SELECT current_setting('server_version');"))
    check_fixture(options.database)
    if options.lab_database:
        check_lab(options.database, options.lab_database)
    else:
        print("\nEXPLAIN ANALYZE fixture")
        print(execute(options.database, FIXTURE, FROM, TO, "hour", explain=True))


if __name__ == "__main__":
    main()
