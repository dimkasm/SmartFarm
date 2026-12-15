"""Additional SmartFarm tick invariants against the real, isolated PostgreSQL schema."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Barrier

import pytest

from app.db import connect, lock_state
from simulation import tick as simulation


def _step(api):
    assert api.post("/api/v1/simulation/step", json={}).status_code == 202
    with connect() as db:
        assert simulation.tick(db)


def test_partial_second_pump_stops_first_without_shortening_its_run(database):
    """E05/E08: zones share a tank; a later zone can empty it on the same tick."""
    with connect() as db:
        lock_state(db)
        db.execute("""
            INSERT INTO equipment_runs (equipment_id, planting_id, mode, started_at, ended_at, start_reason, end_reason)
            VALUES (1, 1, 'AUTO', '2026-01-01T08:00Z', '2026-01-01T10:52Z', 'FIXTURE', 'FIXTURE');
            SELECT consume_water(1, 1, 172, 'prior-use', '2026-01-01T08:00Z');
            UPDATE zone_state SET scenario = 'DRY' WHERE zone_id = 2;
            UPDATE simulation_state SET simulated_at = '2026-01-01T11:00Z', tick_no = 36, pending_step = true;
            """)
        assert simulation.tick(db)
        runs = db.execute("""
            SELECT equipment_id, ended_at - started_at AS runtime, end_reason
            FROM equipment_runs WHERE start_reason <> 'FIXTURE' ORDER BY equipment_id
            """).fetchall()
        assert runs == [
            {"equipment_id": 1, "runtime": timedelta(minutes=5), "end_reason": "WATER_EMPTY"},
            {"equipment_id": 3, "runtime": timedelta(minutes=3), "end_reason": "WATER_EMPTY"},
            {"equipment_id": 4, "runtime": None, "end_reason": None},  # Fan not affected.
        ]
        assert db.execute("SELECT water_l FROM resource_balances").fetchone()["water_l"] == 0
        assert db.execute("SELECT count(*) FROM alerts WHERE code='WATER_EMPTY'").fetchone()["count"] == 1
        db.execute("""
            CALL refill_water(1, 20, 'recovery', '2026-01-01T11:05Z');
            UPDATE simulation_state SET pending_step = true;
            """)
        assert simulation.tick(db)
        assert db.execute("SELECT water_l FROM resource_balances").fetchone()["water_l"] == 10
        assert db.execute("SELECT status FROM alerts WHERE code='WATER_EMPTY'").fetchone()["status"] == "RESOLVED"


@pytest.mark.parametrize(("minimum", "maximum", "expected"), [
    ("38.9954", "24.0027", []),
    ("38.9955", "24.0026", ["HIGH_TEMP", "LOW_MOISTURE"]),
])
def test_strict_alerts_use_database_precision(database, minimum, maximum, expected):
    # At seed 42, zone A, tick 1 these initial values produce exactly 38.9954% and 24.0027°C.
    with connect() as db:
        lock_state(db)
        db.execute("UPDATE zone_state SET moisture_pct = 35.1, temperature_c = 24 WHERE zone_id = 1")
        db.execute("""
            UPDATE plantings SET moisture_min = %s, temp_target = 22, temp_max = %s WHERE zone_id = 1
            """, (minimum, maximum))
        db.execute("UPDATE simulation_state SET pending_step = true")
        assert simulation.tick(db)
        actual = db.execute("SELECT kind, value FROM v_latest_readings WHERE zone_id = 1")
        assert {r["kind"]: r["value"] for r in actual} == {"TEMP": Decimal("24.0027"), "MOISTURE": Decimal("38.9954")}
        alerts = db.execute("SELECT code FROM alerts WHERE zone_id = 1 ORDER BY code")
        assert [r["code"] for r in alerts] == expected


@pytest.mark.parametrize(("scenario", "sensor", "equipment"), [("DRY", "MOISTURE", "PUMP"), ("HOT", "TEMP", "FAN")])
def test_missing_sensor_is_not_a_valid_control_input(api, scenario, sensor, equipment):
    """An incomplete virtual zone does not have access to a phantom measurement."""
    zone = api.post("/api/v1/zones", json={"greenhouse_id": 1, "name": "Test", "area_m2": 1}).json()["id"]
    assert api.post("/api/v1/plantings", json={"zone_id": zone, "crop_id": 1, "quantity": 1}).status_code == 201
    with connect() as db:
        db.execute("DELETE FROM sensors WHERE zone_id = %s AND kind = %s", (zone, sensor))
    assert api.put(f"/api/v1/zones/{zone}/scenario", json={"scenario": scenario}).status_code == 200
    _step(api)
    with connect() as db:
        assert not db.execute("SELECT is_on FROM v_equipment WHERE zone_id = %s AND kind = %s", (zone, equipment)).fetchone()["is_on"]
        assert db.execute("SELECT code FROM alerts WHERE zone_id = %s", (zone,)).fetchall() == [
            {"code": f"SENSOR_OFFLINE_{sensor}"},
        ]
        db.execute("INSERT INTO sensors(zone_id, kind) VALUES (%s, %s)", (zone, sensor))
    _step(api)
    with connect() as db:
        assert db.execute("SELECT is_on FROM v_equipment WHERE zone_id = %s AND kind = %s", (zone, equipment)).fetchone()["is_on"]
        assert db.execute("""
            SELECT status FROM alerts WHERE zone_id = %s AND code = %s
            """, (zone, f"SENSOR_OFFLINE_{sensor}")).fetchone()["status"] == "RESOLVED"


def test_acknowledged_low_waits_for_a_fresh_measurement(api):
    """E07/E10: offline is not proof of recovery; MANUAL must not restart by itself."""
    _step(api)
    active = api.get("/api/v1/alerts", params={"zone_id": 1}).json()["items"]
    low, = [a for a in active if a["code"] == "LOW_MOISTURE"]
    assert api.post(f'/api/v1/alerts/{low["id"]}/ack', json={}).status_code == 200
    assert api.patch("/api/v1/equipment/1/mode", json={"mode": "MANUAL"}).status_code == 200
    assert api.post("/api/v1/equipment/1/command", json={"command": "ON"}).json()["is_on"]
    assert api.put("/api/v1/zones/1/scenario", json={"scenario": "SENSOR_OFFLINE"}).status_code == 200
    with connect() as db:
        # Even if the unobservable soil state recovers, the controller gets no fresh reading.
        db.execute("UPDATE zone_state SET moisture_pct = 72 WHERE zone_id = 1")
    _step(api)
    _step(api)
    events = api.get("/api/v1/alerts", params={"zone_id": 1}).json()["items"]
    assert sorted((e["code"], e["status"]) for e in events) == [
        ("LOW_MOISTURE", "ACKNOWLEDGED"), ("SENSOR_OFFLINE_MOISTURE", "OPEN"),
    ]
    assert api.put("/api/v1/zones/1/scenario", json={"scenario": "HOT"}).status_code == 200
    _step(api)
    zone = api.get("/api/v1/zones/1").json()
    pump, fan = zone["equipment"]
    assert not pump["is_on"] and not pump["manual_requested"] and fan["is_on"]
    assert all(not sensor["is_stale"] for sensor in zone["sensors"])
    assert [a["code"] for a in api.get("/api/v1/alerts", params={"zone_id": 1}).json()["items"]] == ["HIGH_TEMP"]


def test_two_consumers_advance_one_pending_step_once(api):
    """E04/E09: two independent transactions contend for the same paused request."""
    assert api.post("/api/v1/simulation/step", json={}).status_code == 202
    barrier = Barrier(2, timeout=10)

    def advance():
        with connect() as db:
            barrier.wait()
            return simulation.tick(db)

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(advance) for _ in range(2)]
        assert sorted(f.result(timeout=20) for f in futures) == [False, True]
    with connect() as db:
        state = db.execute("SELECT tick_no, pending_step, simulated_at FROM simulation_state").fetchone()
        assert state["tick_no"] == 1 and not state["pending_step"]
        assert state["simulated_at"].isoformat() == "2026-01-01T08:05:00+00:00"
        assert db.execute("SELECT count(*) FROM sensor_readings").fetchone()["count"] == 16
        assert db.execute("SELECT count(*) FROM resource_movements").fetchone()["count"] == 4


def test_late_failure_preserves_pending_and_all_observations(api, monkeypatch):
    """Roll back even when every zone has already written its readings and alerts."""
    assert api.put("/api/v1/zones/3/scenario", json={"scenario": "SENSOR_OFFLINE"}).status_code == 200
    assert api.post("/api/v1/simulation/step", json={}).status_code == 202
    before = api.get("/api/v1/dashboard").json()
    reconcile = simulation.reconcile

    def fail_after_zones(db, farm, zone, *args):
        reconcile(db, farm, zone, *args)
        if zone is None:
            assert db.execute("SELECT count(*) FROM sensor_readings").fetchone()["count"] == 15
            assert db.execute("SELECT count(*) FROM alerts").fetchone()["count"] == 3
            raise RuntimeError("after all zone writes")

    with monkeypatch.context() as injection:
        injection.setattr(simulation, "reconcile", fail_after_zones)
        with pytest.raises(RuntimeError, match="after all zone writes"), connect() as db:
            simulation.tick(db)
    assert api.get("/api/v1/dashboard").json() == before
    with connect() as db:
        assert simulation.tick(db)
        assert db.execute("SELECT count(*) FROM sensor_readings").fetchone()["count"] == 15
        assert db.execute("SELECT count(*) FROM alerts").fetchone()["count"] == 3
        assert db.execute("SELECT water_l FROM resource_balances").fetchone()["water_l"] == 175


def test_missing_zone_state_cannot_skip_a_running_fan(api):
    _step(api)
    assert api.post("/api/v1/simulation/step", json={}).status_code == 202
    with connect() as db:
        before = lock_state(db)
        assert before["pending_step"]
        assert db.execute("SELECT is_on FROM v_equipment WHERE id = 4").fetchone()["is_on"]
        # The schema permits a missing row. Skipping B would leave its fan
        # running without accounting for energy while still advancing the clock.
        with pytest.raises(RuntimeError, match="Missing zone state"), db.transaction():
            db.execute("DELETE FROM zone_state WHERE zone_id = 2")
            simulation.tick(db)
        assert lock_state(db) == before
        assert db.execute("SELECT water_l FROM resource_balances").fetchone()["water_l"] == 175
        assert db.execute("SELECT count(*) FROM sensor_readings").fetchone()["count"] == 16
        assert simulation.tick(db)  # restored zone; retry handles the original request
        assert lock_state(db)["tick_no"] == 2
