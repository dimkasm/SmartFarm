"""BE-05/06: HTTP contracts with a per-test PostgreSQL database and the real tick."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import psycopg

from app.api import controls, monitoring
from app.db import connect
from simulation.tick import tick

BASE = "/api/v1"


def check(response, status=200, code=None):
    assert response.status_code == status, response.text
    data = response.json()
    if code:
        assert data["error"]["code"] == code
    return data


def test_dashboard_queries_do_not_grow_with_zone_count(api, monkeypatch):
    execute = psycopg.Connection.execute
    selects = []

    def count_selects(db, *args, **kwargs):
        result = execute(db, *args, **kwargs)
        if result.statusmessage.startswith("SELECT "):
            selects.append(result.statusmessage)
        return result

    monkeypatch.setattr(psycopg.Connection, "execute", count_selects)
    initial = check(api.get(f"{BASE}/dashboard"))
    baseline = len(selects)
    assert len(initial["zones"]) == 4
    with connect() as db:
        db.execute("""
            INSERT INTO zones (greenhouse_id, name, area_m2)
            SELECT 1, 'Extra ' || n, 15 FROM generate_series(1, 16) AS n
        """)
    selects.clear()
    dashboard = check(api.get(f"{BASE}/dashboard"))
    assert len(dashboard["zones"]) == 20
    assert len(selects) == baseline and 0 < baseline <= 7
    assert dashboard["zones"][:4] == initial["zones"]
    for zone in dashboard["zones"][4:]:
        assert zone["planting"] is None and zone["active_alert_count"] == 0
        assert len(zone["sensors"]) == len(zone["equipment"]) == 2
        assert all(s["is_stale"] and s["value"] is None and s["measured_at"] is None for s in zone["sensors"])
    assert dashboard["zones"][0] == check(api.get(f"{BASE}/zones/1"))


def test_dashboard_snapshot_does_not_mix_ticks(api, monkeypatch):
    check(api.post(f"{BASE}/simulation/step", json={}), 202)
    before = check(api.get(f"{BASE}/dashboard"))
    read_state = monitoring.simulation

    def advance_after_first_read(db):
        state = read_state(db)
        with connect() as worker:
            assert tick(worker)
        return state

    with monkeypatch.context() as patch:
        patch.setattr(monitoring, "simulation", advance_after_first_read)
        assert check(api.get(f"{BASE}/dashboard")) == before

    after = check(api.get(f"{BASE}/dashboard"))
    assert after["simulation"]["tick_no"] == 1
    assert not after["simulation"]["pending_step"]
    assert after["resources"]["water_l"] == 175
    assert all(s["measured_at"] == after["simulation"]["simulated_at"] for s in after["zones"][0]["sensors"])


def test_readings_half_open_exact_limit_and_filter(api):
    with connect() as db:
        db.execute("""
            INSERT INTO sensor_readings (sensor_id, planting_id, measured_at, value)
            SELECT 1, 1, '2026-01-01T08:00Z'::timestamptz + n * interval '1 second', 25
            FROM generate_series(1, 9999) AS n
        """)
    path = f"{BASE}/zones/1/readings"
    window = {"from": "2026-01-01T08:00:00Z", "to": "2026-01-01T11:00:00Z"}
    check(api.get(path, params=window), 422, "RANGE_TOO_LARGE")
    readings = check(api.get(path, params={**window, "kind": "TEMP"}))["items"]
    assert len(readings) == 10_000 and all(r["kind"] == "TEMP" for r in readings)
    assert readings == sorted(readings, key=lambda row: row["measured_at"])
    first_second = check(api.get(path, params={**window, "to": "2026-01-01T08:00:01Z"}))["items"]
    assert [r["sensor_id"] for r in first_second] == [1, 2]
    assert first_second[0] == readings[0]
    offset = {"from": "2026-01-01T11:00:00+03:00", "to": "2026-01-01T11:00:01+03:00"}
    assert check(api.get(path, params=offset))["items"] == first_second
    check(api.get(path, params={**window, "from": "1234567890"}), 422, "VALIDATION_ERROR")
    check(api.get(path, params={**window, "kind": "PH"}), 422, "VALIDATION_ERROR")
    check(api.get(f"{BASE}/zones/999/readings", params=window), 404, "NOT_FOUND")


def test_only_worker_completes_single_concurrent_step(api):
    step = f"{BASE}/simulation/step"
    mode = f"{BASE}/simulation/mode"
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: api.post(step, json={}), range(2)))
    success, conflict = sorted(responses, key=lambda r: r.status_code)
    pending = check(success, 202)
    assert pending["pending_step"] and pending["tick_no"] == 0
    check(conflict, 409, "STEP_PENDING")
    check(api.post(mode, json={"mode": "RUNNING"}), 409, "STEP_PENDING")
    assert check(api.get(f"{BASE}/simulation")) == pending
    with connect() as db:
        assert tick(db)
    with connect() as db:
        assert not tick(db)
    status = check(api.post(mode, json={"mode": "RUNNING"}))
    assert not status["pending_step"] and status["worker_alive"] and status["tick_no"] == 1
    check(api.post(step, json={}), 409, "MODE_CONFLICT")
    assert check(api.post(mode, json={"mode": "PAUSED"}))["tick_no"] == 1


def test_manual_safety_uses_the_same_model_clock_as_the_dashboard(api):
    pump = f"{BASE}/equipment/1"
    check(api.patch(f"{pump}/mode", json={"mode": "MANUAL"}))
    with connect() as db:
        db.execute("""UPDATE simulation_state SET simulated_at = simulated_at + interval '10 minutes',
                      heartbeat_at = clock_timestamp() - interval '11 seconds'""")
    snapshot = check(api.get(f"{BASE}/dashboard"))
    assert not snapshot["simulation"]["worker_alive"]
    assert not any(s["is_stale"] for s in snapshot["zones"][0]["sensors"])
    assert check(api.post(f"{pump}/command", json={"command": "ON"}))["is_on"]
    check(api.post(f"{pump}/command", json={"command": "OFF"}))
    with connect() as db:
        db.execute("UPDATE simulation_state SET simulated_at = simulated_at + interval '1 microsecond'")
    assert all(s["is_stale"] for s in check(api.get(f"{BASE}/zones/1"))["sensors"])
    check(api.post(f"{pump}/command", json={"command": "ON"}), 409, "SENSOR_OFFLINE")
    check(api.patch(f"{BASE}/equipment/7/mode", json={"mode": "MANUAL"}))
    check(api.post(f"{BASE}/equipment/7/command", json={"command": "ON"}), 409, "INVALID_STATE")


def test_manual_repeat_has_no_writes_and_mode_switch_closes_run(api):
    pump = f"{BASE}/equipment/1"
    command = f"{pump}/command"
    check(api.patch(f"{pump}/mode", json={"mode": "MANUAL"}))
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(lambda _: check(api.post(command, json={"command": "ON"})), range(2)))
    assert replies[0] == replies[1]
    assert replies[0]["is_on"] and replies[0]["manual_requested"] and "run_id" not in replies[0]
    with connect() as db:
        version = db.execute("SELECT xmin FROM equipment WHERE id = 1").fetchone()
    assert check(api.post(command, json={"command": "ON"})) == replies[0]
    with connect() as db:
        assert db.execute("SELECT xmin FROM equipment WHERE id = 1").fetchone() == version
    auto = check(api.patch(f"{pump}/mode", json={"mode": "AUTO"}))
    assert not auto["is_on"] and not auto["manual_requested"]
    check(api.post(command, json={"command": "OFF"}), 409, "MODE_CONFLICT")
    with connect() as db:
        run, = db.execute("SELECT * FROM equipment_runs WHERE equipment_id = 1")
    assert run["end_reason"] == "MODE_CHANGED" and run["ended_at"] == run["started_at"]


def test_scenario_takes_effect_only_on_tick_and_safety_is_per_device(api):
    scenario = f"{BASE}/zones/1/scenario"
    check(api.put(scenario, json={"scenario": "UNKNOWN"}), 422, "VALIDATION_ERROR")
    check(api.put(scenario, json={"scenario": "SENSOR_OFFLINE"}))
    for device in (1, 2):
        check(api.patch(f"{BASE}/equipment/{device}/mode", json={"mode": "MANUAL"}))
        check(api.post(f"{BASE}/equipment/{device}/command", json={"command": "ON"}))
    check(api.post(f"{BASE}/simulation/step", json={}), 202)
    with connect() as db:
        assert tick(db)
    overview = check(api.get(f"{BASE}/zones/1"))
    pump, fan = overview["equipment"]
    assert not pump["is_on"] and not pump["manual_requested"] and fan["is_on"]
    assert check(api.get(f"{BASE}/resources"))["water_l"] == 180
    check(api.post(f"{BASE}/equipment/1/command", json={"command": "ON"}), 409, "SENSOR_OFFLINE")


def test_command_rollback_on_database_error_after_run_open(api, monkeypatch):
    check(api.patch(f"{BASE}/equipment/1/mode", json={"mode": "MANUAL"}))
    original = controls.open_run

    def fail_after_open(*args):
        original(*args)
        raise psycopg.OperationalError("injected abort")

    monkeypatch.setattr(controls, "open_run", fail_after_open)
    check(api.post(f"{BASE}/equipment/1/command", json={"command": "ON"}), 503, "DB_UNAVAILABLE")
    with connect() as db:
        assert not db.execute("SELECT id FROM equipment_runs").fetchall()
        assert not db.execute("SELECT manual_requested FROM equipment WHERE id = 1").fetchone()["manual_requested"]


def test_missing_state_does_not_return_a_null_success(api):
    with connect() as db:
        db.execute("DELETE FROM simulation_state")
    for path in ("/simulation", "/dashboard", "/zones/1"):
        check(api.get(BASE + path), 503, "DB_UNAVAILABLE")


def test_empty_water_blocks_only_pump_and_counts_farm_alert_once(api):
    pump = f"{BASE}/equipment/1"
    check(api.patch(f"{pump}/mode", json={"mode": "MANUAL"}))
    check(api.post(f"{pump}/command", json={"command": "ON"}))
    # Three litres remain; the next tick stops the pump and clears its request.
    with connect() as db:
        db.execute("""
            SELECT consume_water(farm_id, run_id, 177, 'earlier-use', simulated_at)
            FROM simulation_state CROSS JOIN v_equipment WHERE id = 1
        """)
    check(api.post(f"{BASE}/simulation/step", json={}), 202)
    with connect() as db:
        assert tick(db)
    dashboard = check(api.get(f"{BASE}/dashboard"))
    assert dashboard["resources"]["water_l"] == 0
    assert dashboard["active_alert_count"] == 1 + sum(z["active_alert_count"] for z in dashboard["zones"])
    device = dashboard["zones"][0]["equipment"][0]
    assert not device["is_on"] and not device["manual_requested"]
    check(api.post(f"{pump}/command", json={"command": "ON"}), 409, "WATER_EMPTY")
    check(api.patch(f"{BASE}/equipment/2/mode", json={"mode": "MANUAL"}))
    assert check(api.post(f"{BASE}/equipment/2/command", json={"command": "ON"}))["is_on"]


def test_worker_and_manual_command_serialize_for_twenty_ticks(api, monkeypatch):
    check(api.post(f"{BASE}/simulation/mode", json={"mode": "RUNNING"}))
    check(api.patch(f"{BASE}/equipment/1/mode", json={"mode": "MANUAL"}))
    # Race real transactions at the first state lock, not via timing sleeps.
    barrier = Barrier(2, timeout=10)
    lock = controls.lock_state

    def synchronized_lock(db):
        barrier.wait()
        return lock(db)

    def advance():
        with connect() as db:
            barrier.wait()
            return tick(db)

    monkeypatch.setattr(controls, "lock_state", synchronized_lock)
    with ThreadPoolExecutor(max_workers=1) as pool:
        for index in range(20):
            future = pool.submit(advance)
            requested = index % 2 == 0
            result = check(api.post(f"{BASE}/equipment/1/command", json={"command": "ON" if requested else "OFF"}))
            assert future.result(timeout=15)
            assert result["is_on"] == result["manual_requested"] == requested
    assert check(api.get(f"{BASE}/simulation"))["tick_no"] == 20
    # Either lock order is valid. The ledger must match the actual run intervals.
    with connect() as db:
        durations = db.execute("""
            SELECT count(*) AS runs, count(ended_at) AS closed,
                   sum(extract(epoch FROM ended_at - started_at)) / 60 AS minutes
            FROM equipment_runs WHERE equipment_id = 1
        """).fetchone()
        litres = db.execute("""
            SELECT coalesce(sum(m.quantity), 0) AS used FROM resource_movements m
            JOIN equipment_runs r ON r.id = m.run_id WHERE equipment_id = 1 AND kind = 'WATER_L'
        """).fetchone()["used"]
    assert durations["runs"] == durations["closed"] == 10
    assert litres == durations["minutes"]  # Seed pump: 1 litre per minute.


def test_missing_balance_fails_closed_before_opening_a_run(api):
    check(api.patch(f"{BASE}/equipment/1/mode", json={"mode": "MANUAL"}))
    with connect() as db:
        db.execute("DELETE FROM resource_balances")
    check(api.get(f"{BASE}/dashboard"), 503, "DB_UNAVAILABLE")
    check(api.post(f"{BASE}/equipment/1/command", json={"command": "ON"}), 503, "DB_UNAVAILABLE")
    with connect() as db:
        assert not db.execute("SELECT id FROM equipment_runs").fetchall()
