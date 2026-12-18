"""Regression tests for DB-11 on seeded, isolated PostgreSQL databases."""

import pytest
from psycopg.errors import CheckViolation

from app.db import connect


@pytest.fixture
def scope(database):
    with connect() as db:
        first = db.execute("SELECT id FROM farms ORDER BY id LIMIT 1").fetchone()["id"]
        second = db.execute("""
            INSERT INTO farms (name, water_price_per_l, energy_price_per_kwh)
            VALUES ('DB-11 second farm', 0.1, 5) RETURNING id
            """).fetchone()["id"]
        house = db.execute("""
            INSERT INTO greenhouses (farm_id, name) VALUES (%s, 'DB-11 house') RETURNING id
            """, (second,)).fetchone()["id"]
        zone = db.execute("""
            INSERT INTO zones (greenhouse_id, name, area_m2)
            VALUES (%s, 'A', 25) RETURNING id
            """, (house,)).fetchone()["id"]
        return first, second, zone


def insert_alert(db, farm, zone):
    return db.execute("""
        INSERT INTO alerts (farm_id, zone_id, code, severity, opened_at)
        VALUES (%s, %s, 'LOW_MOISTURE', 'WARNING', '2026-01-01T08:00:00Z')
        RETURNING id
        """, (farm, zone)).fetchone()["id"]


def test_alert_cannot_reference_another_farms_zone(scope):
    first, second, zone = scope
    with connect() as db:
        with pytest.raises(CheckViolation, match="Scope mismatch"), db.transaction():
            insert_alert(db, first, zone)
        alert = insert_alert(db, second, zone)
        with pytest.raises(CheckViolation, match="Scope mismatch"), db.transaction():
            db.execute("UPDATE alerts SET farm_id = %s WHERE id = %s", (first, alert))
        assert db.execute("SELECT farm_id FROM alerts WHERE id = %s", (alert,)).fetchone()["farm_id"] == second
        db.execute("""
            INSERT INTO alerts (farm_id, code, severity, opened_at)
            VALUES (%s, 'WATER_EMPTY', 'CRITICAL', '2026-01-01T08:00:00Z')
            """, (first,))


def test_run_requires_equipment_and_planting_in_same_zone(scope):
    _, _, second_zone = scope
    with connect() as db:
        planting = db.execute("""
            SELECT id, zone_id FROM plantings WHERE status = 'ACTIVE' ORDER BY id LIMIT 1
            """).fetchone()
        pumps = db.execute("""
            SELECT id, zone_id FROM equipment WHERE kind = 'PUMP'
              AND zone_id IN (%s, %s)
            """, (planting["zone_id"], second_zone)).fetchall()
        equipment = {row["zone_id"]: row["id"] for row in pumps}
        statement = """
            INSERT INTO equipment_runs (equipment_id, planting_id, mode, started_at, start_reason)
            VALUES (%s, %s, 'AUTO', '2026-01-01T08:00:00Z', 'DB-11 test') RETURNING id
            """
        with pytest.raises(CheckViolation, match="Scope mismatch"), db.transaction():
            db.execute(statement, (equipment[second_zone], planting["id"]))
        valid = db.execute(statement, (equipment[planting["zone_id"]], planting["id"])).fetchone()["id"]
        with pytest.raises(CheckViolation, match="Scope mismatch"), db.transaction():
            db.execute("UPDATE equipment_runs SET equipment_id = %s WHERE id = %s",
                       (equipment[second_zone], valid))
        assert db.execute("SELECT planting_id FROM equipment_runs WHERE id = %s", (valid,)).fetchone()["planting_id"] == planting["id"]


def test_parent_change_cannot_invalidate_existing_alert(scope):
    first, second, zone = scope
    with connect() as db:
        alert = insert_alert(db, second, zone)
        house = db.execute("SELECT greenhouse_id FROM zones WHERE id = %s", (zone,)).fetchone()["greenhouse_id"]
        with pytest.raises(CheckViolation, match="Scope mismatch"), db.transaction():
            db.execute("UPDATE greenhouses SET farm_id = %s WHERE id = %s", (first, house))
        assert db.execute("SELECT farm_id FROM greenhouses WHERE id = %s", (house,)).fetchone()["farm_id"] == second
        assert db.execute("SELECT farm_id FROM alerts WHERE id = %s", (alert,)).fetchone()["farm_id"] == second
