"""SIM-04: verify the persisted ledger, run intervals and actuator effects on PostgreSQL."""

from datetime import timedelta
from decimal import Decimal

import psycopg
import pytest

from app.db import connect, lock_state
from simulation.operations import open_run, use_resources, water_balance
from simulation.tick import tick


def step(db):
    db.execute("UPDATE simulation_state SET pending_step = true")
    assert tick(db)


def test_seed_tariffs_keys_and_cooling_against_same_tick_without_fan(database):
    with connect() as db:
        state = lock_state(db)
        with db.transaction(force_rollback=True):
            db.execute("UPDATE equipment SET mode = 'MANUAL' WHERE kind = 'FAN'")
            step(db)
            uncooled = db.execute("SELECT temperature_c FROM zone_state WHERE zone_id = 2").fetchone()

        step(db)
        cooled = db.execute("SELECT temperature_c FROM zone_state WHERE zone_id = 2").fetchone()
        assert uncooled["temperature_c"] - cooled["temperature_c"] == 1
        assert water_balance(db, state["farm_id"]) == 175

        movements = db.execute("""
            SELECT m.*, e.zone_id, e.kind AS device, r.started_at
            FROM resource_movements m JOIN equipment_runs r ON r.id = m.run_id
            JOIN equipment e ON e.id = r.equipment_id WHERE direction = 'USE'
            """).fetchall()
        assert len(movements) == 3
        assert {(r["zone_id"], r["device"], r["kind"], r["quantity"], r["unit_price"]) for r in movements} == {
            (1, "PUMP", "WATER_L", 5, Decimal("0.1")),
            (1, "PUMP", "ENERGY_KWH", Decimal("0.025"), 5),
            (2, "FAN", "ENERGY_KWH", Decimal("0.0417"), 5),
        }
        for row in movements:
            assert row["started_at"] == row["occurred_at"] == state["simulated_at"]
            assert row["operation_key"] == f'{state["farm_id"]}:1:{row["run_id"]}:{row["kind"]}'


@pytest.mark.parametrize(("litres", "flow", "power", "microseconds", "energy"), [
    ("3", "1", "0.3", 180_000_000, "0.0150"),
    ("3.01", "1", "0.3", 180_600_000, "0.0151"),  # exactly 0.01505
    ("0.01", "1", "0.3", 600_000, "0.0001"),     # smallest nonzero half-up result
    ("0.0099", "1", "0.3", 594_000, None),       # never insert a zero movement
    ("3.3", "13", "0.13", 15_230_769, "0.0006"),  # repeating duration, exactly 0.00055
])
def test_partial_pump_minutes_and_ledger_round_half_up(database, litres, flow, power, microseconds, energy):
    with connect() as db:
        state = lock_state(db)
        # Account for previous water use after the seed refill; never edit the balance.
        used = 180 - Decimal(litres)
        start = state["simulated_at"]
        prior = db.execute("""
            INSERT INTO equipment_runs (equipment_id, planting_id, mode, started_at, ended_at, start_reason, end_reason)
            VALUES (1, 1, 'AUTO', %s, %s, 'FIXTURE', 'FIXTURE') RETURNING id
            """, (start, start + timedelta(microseconds=int(used * 60_000_000)))).fetchone()
        db.execute("SELECT consume_water(1, %s, %s, 'prior-use', %s)", (prior["id"], used, start))
        at = start + timedelta(hours=3)
        db.execute("UPDATE simulation_state SET simulated_at = %s, tick_no = 36", (at,))
        pump = db.execute("""
            UPDATE equipment SET flow_l_min = %s, power_kw = %s, mode = 'MANUAL', manual_requested = true
            WHERE id = 1 RETURNING *
            """, (Decimal(flow), Decimal(power))).fetchone()
        run_id = open_run(db, pump, 1, at, "MANUAL")
        step(db)
        run = db.execute("""
            SELECT r.*, e.manual_requested FROM equipment_runs r JOIN equipment e ON e.id = r.equipment_id
            WHERE r.id = %s
            """, (run_id,)).fetchone()
        assert run["ended_at"] - run["started_at"] == timedelta(microseconds=microseconds)
        assert run["end_reason"] == "WATER_EMPTY" and not run["manual_requested"]
        assert water_balance(db, 1) == 0
        usage = db.execute("SELECT kind, quantity FROM resource_movements WHERE run_id = %s", (run["id"],)).fetchall()
        expected = {"WATER_L": Decimal(litres)}
        if energy is not None:
            expected["ENERGY_KWH"] = Decimal(energy)
        assert len(usage) == len(expected)
        assert {r["kind"]: r["quantity"] for r in usage} == expected


def test_repeated_resource_key_is_idempotent_but_not_for_changed_payload(database):
    with connect() as db:
        state = lock_state(db)
        pump = db.execute("SELECT * FROM equipment WHERE id = 1").fetchone()
        run = open_run(db, pump, 1, state["simulated_at"], "AUTO")
        for _ in range(2):
            assert use_resources(db, state, pump, run, 1) == (5, timedelta(minutes=5))
        assert water_balance(db, 1) == 175
        assert db.execute("SELECT count(*) FROM resource_movements WHERE run_id = %s", (run,)).fetchone()["count"] == 2
        with pytest.raises(psycopg.IntegrityError), db.transaction():
            use_resources(db, state, {**pump, "power_kw": Decimal("0.6")}, run, 1)
        with pytest.raises(psycopg.IntegrityError), db.transaction():
            use_resources(db, state, {**pump, "flow_l_min": Decimal("0.5")}, run, 1)
        with pytest.raises(psycopg.IntegrityError), db.transaction():
            use_resources(db, {**state, "simulated_at": state["simulated_at"] + timedelta(minutes=5)}, pump, run, 1)
        with pytest.raises(psycopg.IntegrityError), db.transaction():
            db.execute("UPDATE farms SET energy_price_per_kwh = 7")
            use_resources(db, state, pump, run, 1)


def test_open_run_rejects_planting_of_another_zone(database):
    with connect() as db:
        state = lock_state(db)
        pump = db.execute("SELECT * FROM equipment WHERE id = 1").fetchone()
        with pytest.raises(psycopg.IntegrityError), db.transaction():
            open_run(db, pump, 2, state["simulated_at"], "AUTO")
        assert db.execute("SELECT count(*) FROM equipment_runs").fetchone()["count"] == 0


def test_no_tick_if_balance_row_is_missing(database):
    with connect() as db:
        state = lock_state(db)
        db.execute("UPDATE simulation_state SET pending_step = true")
        with pytest.raises(psycopg.OperationalError), db.transaction():
            db.execute("DELETE FROM resource_balances")
            tick(db)
        assert lock_state(db) == {**state, "pending_step": True}
        assert tick(db)
        assert water_balance(db, 1) == 175
