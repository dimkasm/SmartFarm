"""Contracts across independent clocks, shared names, layouts and UUIDs."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from time import monotonic, sleep
from uuid import uuid4

import psycopg

from app.db import connect, open_connection

API = "/api/v1"


def add_farm(api, name="Вторая"):
    result = api.post(f"{API}/farms", json={"name": name})
    assert result.status_code == 201, result.text
    return result.json()["id"]


def test_cyrillic_names_are_unique_even_with_c_locale(api):
    ready = Barrier(2, timeout=10)

    def create(name):
        ready.wait()
        return api.post(f"{API}/farms", json={"name": name})

    with ThreadPoolExecutor(max_workers=2) as pool:
        created, duplicate = sorted(pool.map(create, ["  Ёлка  ", "ёлКА"]), key=lambda result: result.status_code)
    assert created.status_code == 201
    assert duplicate.status_code == 409 and duplicate.json()["error"]["code"] == "DUPLICATE_NAME"
    assert api.patch(f"{API}/farms/1", json={"name": "ЁЛКА"}).status_code == 409
    # Changing the display case of the same farm is allowed.
    assert api.patch(f"{API}/farms/{created.json()['id']}", json={"name": "ЁЛКА"}).status_code == 200
    assert [row["name"] for row in api.get(f"{API}/farms").json()["items"]] == ["SmartFarm", "ЁЛКА"]


def test_missing_default_clock_never_redirects_commands_to_next_farm(api):
    second = add_farm(api)
    with connect() as db:
        db.execute("DELETE FROM simulation_state WHERE farm_id = 1")
    for result in (
        api.get(f"{API}/health"), api.get(f"{API}/dashboard?farm=all"),
        api.post(f"{API}/simulation/step", json={}), api.post(f"{API}/simulation/step?farm=1", json={}),
        api.post(f"{API}/resources/water/refill", json={"quantity_l": 1, "operation_key": str(uuid4())}),
    ):
        assert result.status_code == 503 and result.json()["error"]["code"] == "DB_UNAVAILABLE"
    assert not api.get(f"{API}/simulation?farm={second}").json()["pending_step"]
    assert api.get(f"{API}/resources?farm={second}").json()["water_l"] == 0
    assert api.post(f"{API}/simulation/step?farm=888", json={}).status_code == 404
    assert api.post(f"{API}/simulation/step?farm={second}", json={}).status_code == 202


def test_scoped_greenhouse_layout_rejects_stale_and_cross_farm_writes(api):
    second = add_farm(api)
    scope = {"farm": second}
    house = api.post(f"{API}/greenhouses", params=scope, json={
        "name": "Теплица 1", "area_m2": 7, "zones": [{"name": "A", "area_m2": 3}],
    }).json()
    zone = house["zones"][0]
    assert not zone["has_history"]
    layout = {"name": house["name"], "area_m2": 7, "layout_version": house["layout_version"],
              "zones": [{"id": zone["id"], "name": "A", "area_m2": 5}]}
    path = f"{API}/greenhouses/{house['id']}"
    assert api.put(path, json=layout).status_code == 404
    assert api.put(path, params=scope, json={**layout, "zones": [
        {"id": 1, "name": "A", "area_m2": 5},
    ]}).status_code == 422
    assert api.get(f"{API}/farm", params=scope).json()["greenhouses"] == [house]
    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = list(pool.map(lambda _: api.put(path, json=layout, params=scope), range(2)))
    success, conflict = sorted(attempts, key=lambda x: x.status_code)
    assert success.status_code == 200 and success.json()["zones"][0]["area_m2"] == 5
    assert conflict.status_code == 409 and conflict.json()["error"]["code"] == "LAYOUT_CHANGED"
    assert api.get(f"{API}/zones/1").json()["area_m2"] == 50


def test_catalogue_and_aggregate_dashboard_are_batched_and_keep_each_farm_clock(api, monkeypatch):
    second = add_farm(api)
    third = add_farm(api, "Пустая")
    with connect() as db:
        db.execute("INSERT INTO greenhouses (farm_id, name) SELECT %s, 'Теплица ' || n FROM generate_series(1,18) n",
                   (second,))
        db.execute("INSERT INTO zones (greenhouse_id, name, area_m2) SELECT id, 'A', 1 FROM greenhouses WHERE farm_id = %s",
                   (second,))
        db.execute("""
            INSERT INTO sensor_readings (sensor_id, measured_at, value)
            SELECT s.id, '2026-01-01T08:00:00Z', 20 FROM sensors s JOIN v_zone_overview z ON s.zone_id = z.id
            WHERE z.farm_id = %s
        """, (second,))
        db.execute("UPDATE simulation_state SET simulated_at = simulated_at + interval '15 minutes' WHERE farm_id = %s",
                   (second,))
        db.execute("""
            INSERT INTO alerts (farm_id, zone_id, code, severity, status, opened_at, acknowledged_at)
            VALUES (1, 1, 'LOW_MOISTURE', 'WARNING', 'ACKNOWLEDGED', '2026-01-01T08:00Z', '2026-01-01T08:00Z'),
                   (%s, NULL, 'WATER_EMPTY', 'CRITICAL', 'OPEN', '2026-01-01T08:00Z', NULL)
        """, (second,))
    calls = []
    execute = psycopg.Connection.execute

    def counted(db, *args, **kwargs):
        result = execute(db, *args, **kwargs)
        if result.statusmessage.startswith("SELECT "):
            calls.append(result.statusmessage)
        return result

    monkeypatch.setattr(psycopg.Connection, "execute", counted)
    farms = api.get(f"{API}/farms").json()["items"]
    assert [len(row["greenhouses"]) for row in farms] == [2, 18, 0]
    assert all(zone["has_history"] for farm in farms for house in farm["greenhouses"] for zone in house["zones"])
    assert 0 < len(calls) <= 3
    calls.clear()
    dashboard = api.get(f"{API}/dashboard?farm=all").json()
    assert 0 < len(calls) <= 7
    assert dashboard["simulation"] is None and dashboard["resources"] is None
    assert set(dashboard["farm_simulations"]) == {"1", str(second), str(third)}
    assert dashboard["farm_alert_counts"] == {
        "1": {"WARNING": 1, "CRITICAL": 0}, str(second): {"WARNING": 0, "CRITICAL": 1},
        str(third): {"WARNING": 0, "CRITICAL": 0},
    }
    assert dashboard["active_alert_count"] == 2
    assert sum(zone["active_alert_count"] for zone in dashboard["zones"]) == 1
    assert len(dashboard["zones"]) == 22
    assert not any(sensor["is_stale"] for zone in dashboard["zones"][:4] for sensor in zone["sensors"])
    assert all(sensor["is_stale"] for zone in dashboard["zones"][4:] for sensor in zone["sensors"])
    assert api.get(f"{API}/dashboard?farm={second}").json()["zones"] == dashboard["zones"][4:]
    assert api.get(f"{API}/dashboard?farm={third}").json()["zones"] == []


def test_simultaneous_same_uuid_on_different_farms_is_one_conflict(api):
    second = add_farm(api)
    payload = {"quantity_l": 5, "operation_key": str(uuid4())}

    def refill(farm):
        return api.post(f"{API}/resources/water/refill?farm={farm}", json=payload)

    # Both procedures have passed the key check before either balance update can
    # complete. This exercises the global UNIQUE constraint, not just a retry.
    with ThreadPoolExecutor(max_workers=2) as pool:
        with connect() as blocker, open_connection(autocommit=True) as watcher:
            blocker.execute("SELECT farm_id FROM resource_balances FOR UPDATE").fetchall()
            pending = [pool.submit(refill, farm) for farm in (1, second)]
            deadline = monotonic() + 8
            while watcher.execute("""
                SELECT count(*) AS waiting FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                AND query LIKE 'CALL refill_water%%'
            """).fetchone()["waiting"] < 2:
                assert monotonic() < deadline, "Both refill requests must reach the balance lock."
                sleep(0.01)
        success, error = sorted([future.result(timeout=10) for future in pending], key=lambda result: result.status_code)
    assert success.status_code == 200
    assert error.status_code == 409 and error.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"
    with connect() as db:
        assert db.execute("SELECT sum(water_l) AS water FROM resource_balances").fetchone()["water"] == 185
        assert db.execute("SELECT count(*) AS n FROM resource_movements WHERE operation_key=%s",
                          (payload["operation_key"],)).fetchone()["n"] == 1


def test_ambiguous_farm_selection_never_updates_either_clock(api):
    second = add_farm(api)
    ambiguous = f"?farm=1&farm={second}"
    for result in (api.post(f"{API}/simulation/step{ambiguous}", json={}), api.get(f"{API}/dashboard{ambiguous}")):
        assert result.status_code == 422 and result.json()["error"]["code"] == "VALIDATION_ERROR"
    for farm in (1, second):
        assert not api.get(f"{API}/simulation?farm={farm}").json()["pending_step"]


def test_missing_zone_state_cannot_hide_floor_space_or_overwrite_layout(api):
    second = add_farm(api)
    house = api.post(f"{API}/greenhouses", json={
        "name": "План", "area_m2": 100, "zones": [{"name": "Старая", "area_m2": 90}],
    }).json()
    zone_id = house["zones"][0]["id"]
    with connect() as db:
        db.execute("DELETE FROM zone_state WHERE zone_id = %s", (zone_id,))
    for path in ("health", "farm", "farms", "dashboard", "dashboard?farm=all", f"zones/{zone_id}"):
        assert api.get(f"{API}/{path}").status_code == 503
    result = api.put(f"{API}/greenhouses/{house['id']}", json={
        "name": "План", "area_m2": 100, "layout_version": house["layout_version"],
        "zones": [{"name": "Новая", "area_m2": 90}],
    })
    assert result.status_code == 503 and result.json()["error"]["code"] == "DB_UNAVAILABLE"
    with connect() as db:
        assert db.execute("SELECT id, area_m2 FROM zones WHERE greenhouse_id = %s",
                          (house["id"],)).fetchall() == [{"id": zone_id, "area_m2": 90}]
        assert db.execute("SELECT layout_version FROM greenhouses WHERE id = %s",
                          (house["id"],)).fetchone()["layout_version"] == house["layout_version"]
    assert api.get(f"{API}/dashboard?farm={second}").status_code == 200
