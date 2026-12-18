from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import uuid4

import psycopg
import pytest

from app.db import connect, open_connection
from scripts.migrate import migrate
from scripts.seed import seed
from simulation import tick as worker
from simulation.worker import run_cycle

START = "2026-01-01T08:00:00Z"
PERIOD = {"from": START, "to": "2026-01-01T12:00:00Z"}


def call(api, method, path, status=200, **kwargs):
    response = api.request(method, f"/api/v1{path}", **kwargs)
    assert response.status_code == status, (path, response.text)
    return response.json() if status != 204 else None


def step(api):
    assert call(api, "POST", "/simulation/step", 202, json={})["pending_step"]
    with connect() as db:
        assert worker.tick(db)


def test_migrations_and_monitoring(api):
    migrate()
    seed()
    baseline = call(api, "GET", "/dashboard")
    assert len(baseline["zones"]) == 4
    assert [len(zone["sensors"]) for zone in baseline["zones"]] == [2] * 4
    assert baseline["resources"]["water_l"] == 180
    assert sum(zone["planting"]["quantity"] for zone in baseline["zones"] if zone["planting"]) == 60
    assert call(api, "GET", "/resources/movements", params=PERIOD)["total"] == 1
    with connect() as db:
        assert not worker.tick(db)
    assert call(api, "POST", "/simulation/step", 202, json={})["pending_step"]
    assert call(api, "POST", "/simulation/step", 409, json={})["error"]["code"] == "STEP_PENDING"
    assert call(api, "POST", "/simulation/mode", 409, json={"mode": "RUNNING"})["error"]["code"] == "STEP_PENDING"
    with connect() as db:
        assert worker.tick(db)
    dashboard = call(api, "GET", "/dashboard")
    assert dashboard["simulation"]["tick_no"] == 1
    assert dashboard["simulation"]["simulated_at"].startswith("2026-01-01T08:05")
    assert dashboard["simulation"]["worker_alive"]
    assert dashboard["resources"]["water_l"] == 175
    readings = call(api, "GET", "/zones/1/readings", params=PERIOD)["items"]
    assert len(readings) == 4
    assert readings == sorted(readings, key=lambda row: row["measured_at"])
    assert call(api, "GET", "/zones/1/readings", params={**PERIOD, "from": "2026-01-01T11:00:00Z"}) == {"items": []}
    assert call(api, "GET", "/zones/1/readings", 422, params={"from": START, "to": START})["error"]["code"] == "VALIDATION_ERROR"


def test_farm_catalog_create_and_rename(api):
    existing = call(api, "GET", "/farm")
    new = call(api, "POST", "/farms", 201, json={"name": "  Долина  "})
    assert new["name"] == "Долина" and new["greenhouses"] == []
    scope = {"farm": new["id"]}
    assert call(api, "GET", "/farm", params=scope) == new
    assert call(api, "GET", "/farm") == existing
    assert call(api, "GET", "/resources", params=scope)["water_l"] == 0
    assert call(api, "GET", "/simulation", params=scope)["mode"] == "PAUSED"
    call(api, "POST", "/farms", 409, json={"name": "долина"})
    call(api, "POST", "/farms", 422, json={"name": "  "})
    call(api, "PATCH", "/farms/9999", 404, json={"name": "Овощная"})
    renamed = call(api, "PATCH", f'/farms/{new["id"]}', json={"name": "Овощная"})
    assert renamed == {**new, "name": "Овощная"}
    assert call(api, "GET", "/farms") == {"items": [existing, renamed]}
    call(api, "GET", "/dashboard", 422, params={"farm": -1})
    call(api, "GET", "/dashboard", 404, params={"farm": 9999})
    call(api, "GET", "/resources", 422, params={"farm": "all"})


def test_farm_scope_applies_to_queries_writes_and_worker(api):
    original = call(api, "GET", "/dashboard")
    new = call(api, "POST", "/farms", 201, json={"name": "Южная"})
    scope = {"farm": new["id"]}
    house = call(api, "POST", "/greenhouses", 201, params=scope, json={
        "name": "Теплица 1", "area_m2": 30, "zones": [{"name": "A", "area_m2": 30}],
    })
    zone_id = house["zones"][0]["id"]
    zone = call(api, "GET", f"/zones/{zone_id}", params=scope)
    existing = original["zones"][0]
    equipment_id, planting_id = existing["equipment"][0]["id"], existing["planting"]["id"]
    call(api, "GET", f"/zones/{zone_id}", 404)
    call(api, "GET", "/zones/1", 404, params=scope)
    call(api, "GET", "/zones/1/readings", 404, params={**scope, **PERIOD})
    call(api, "DELETE", "/zones/1", 404, params=scope)
    call(api, "PUT", "/zones/1/scenario", 404, params=scope, json={"scenario": "DRY"})
    call(api, "PATCH", f"/equipment/{equipment_id}/mode", 404, params=scope, json={"mode": "MANUAL"})
    call(api, "GET", f"/plantings/{planting_id}/harvests", 404, params=scope)
    assert call(api, "GET", "/plantings", params=scope) == {"items": []}
    call(api, "POST", "/plantings", 201, params=scope, json={"zone_id": zone_id, "crop_id": 1, "quantity": 10})
    assert call(api, "GET", "/reports/plantings", params={**PERIOD, **scope})["items"][0]["zone_id"] == zone_id
    assert [row["zone_id"] for row in call(api, "GET", "/reports/zones", params={**PERIOD, **scope})["items"]] == [zone_id]
    assert call(api, "GET", "/resources/movements", params={**PERIOD, **scope})["total"] == 0

    call(api, "POST", "/simulation/step", 202, params=scope, json={})
    with open_connection(autocommit=True) as db:
        run_cycle(db)
    view = call(api, "GET", "/dashboard", params=scope)
    assert view["simulation"]["tick_no"] == 1
    assert view["simulation"]["worker_alive"] and view["zones"][0]["id"] == zone["id"]
    assert call(api, "GET", "/simulation")["tick_no"] == 0
    assert len(call(api, "GET", f"/zones/{zone_id}/readings", params={**PERIOD, **scope})["items"]) == 2
    alert = call(api, "GET", "/alerts", params=scope)["items"][0]
    assert alert["code"] == "WATER_EMPTY"
    call(api, "POST", f'/alerts/{alert["id"]}/ack', 404, json={})
    assert call(api, "GET", "/alerts", params={"farm": "all"})["items"] == [alert]
    assert call(api, "POST", f'/alerts/{alert["id"]}/ack', params=scope, json={})["status"] == "ACKNOWLEDGED"
    total = call(api, "GET", "/dashboard", params={"farm": "all"})
    assert total["simulation"] is None and len(total["zones"]) == len(original["zones"]) + 1
    assert total["farm_alert_counts"][str(new["id"])]["CRITICAL"] == 1

    refill = {"operation_key": str(uuid4()), "quantity_l": 50}
    result = call(api, "POST", "/resources/water/refill", params=scope, json=refill)
    assert result["water_l"] == 50
    assert call(api, "POST", "/resources/water/refill", params=scope, json=refill) == result
    assert call(api, "GET", "/resources")["water_l"] == original["resources"]["water_l"]
    assert call(api, "GET", "/resources/movements", params={**PERIOD, **scope})["total"] == 1


def test_greenhouse_layout_is_atomic_and_keeps_planting_snapshots(api):
    first = call(api, "GET", "/farm")["greenhouses"][0]
    before = call(api, "GET", "/zones/1")["planting"]
    period = {**PERIOD, "zone_id": 1}
    original_report = call(api, "GET", "/reports/plantings", params=period)
    zones = [{"id": zone["id"], "name": zone["name"], "area_m2": 25} for zone in first["zones"]]
    zones += [{"name": "C", "area_m2": 25}, {"name": "D", "area_m2": 25}]
    layout = {"name": "Теплица 1", "area_m2": 100, "layout_version": first["layout_version"], "zones": zones}
    path = f'/greenhouses/{first["id"]}'

    result = call(api, "PUT", path, json=layout)
    assert [zone["area_m2"] for zone in result["zones"]] == [25] * 4
    assert [zone["id"] for zone in result["zones"][:2]] == [zone["id"] for zone in first["zones"]]
    assert call(api, "GET", "/zones/1")["planting"] == before
    assert call(api, "PUT", path, 409, json=layout)["error"]["code"] == "LAYOUT_CHANGED"

    assert call(api, "POST", "/zones", 409, json={
        "greenhouse_id": first["id"], "name": "Переполнение", "area_m2": 1,
    })["error"]["code"] == "AREA_EXCEEDED"
    assert call(api, "PATCH", "/zones/1", 409, json={"area_m2": 26})["error"]["code"] == "AREA_EXCEEDED"
    assert call(api, "PUT", path, 409, json={
        **layout, "layout_version": result["layout_version"], "zones": [
            {"id": zone["id"], "name": zone["name"], "area_m2": zone["area_m2"]} for zone in result["zones"][1:]
        ],
    })["error"]["code"] == "HISTORY_EXISTS"
    assert call(api, "GET", "/farm")["greenhouses"][0] == result
    patched = call(api, "PATCH", "/zones/1", json={"area_m2": 24})
    assert patched["area_m2"] == 24
    assert call(api, "GET", "/zones/1")["planting"] == before
    assert call(api, "GET", "/reports/plantings", params=period) == original_report

    call(api, "POST", f'/plantings/{before["id"]}/finish', json={})
    replacement = call(api, "POST", "/plantings", 201, json={
        "zone_id": 1, "crop_id": before["crop_id"], "quantity": before["quantity"],
    })
    assert replacement["area_m2_snapshot"] == 24

    new_house = call(api, "POST", "/greenhouses", 201, json={
        "name": "Рассада", "area_m2": 60, "zones": [{"name": "Первая", "area_m2": 35}],
    })
    new_zone = call(api, "GET", f'/zones/{new_house["zones"][0]["id"]}')
    assert new_house["area_m2"] == 60 and len(new_zone["sensors"]) == 2


def test_cultivar_settings_are_saved_and_used_for_new_plantings(api):
    varieties = call(api, "GET", "/crops")["items"]
    assert {row["name"] for row in varieties if row["crop_type"] == "Огурцы"} >= {"Зозуля F1", "Герман F1"}
    seed()
    assert call(api, "GET", "/crops")["items"] == varieties
    variety = next(row for row in varieties if row["name"] == "Зозуля F1")
    path = f'/crops/{variety["id"]}'
    edited = call(api, "PATCH", path, json={"growth_days": 50, "yield_kg_m2": 5, "temp_target": 24})
    assert edited["crop_type"] == "Огурцы" and edited["growth_days"] == 50
    planting = call(api, "POST", "/plantings", 201, json={"zone_id": 4, "crop_id": variety["id"], "quantity": 10})
    assert planting["expected_kg"] == 200 and planting["temp_target"] == 24
    call(api, "PATCH", path, json={"temp_target": 26, "growth_days": 55})
    assert call(api, "GET", "/plantings?zone_id=4")["items"][0] == planting


def test_farm_and_harvest_lifecycle(api):
    farm = call(api, "GET", "/farm")
    house = farm["greenhouses"][0]["id"]
    payload = {"greenhouse_id": house, "name": "  Новая  ", "area_m2": 18.5}
    assert call(api, "POST", "/zones", 422, json={**payload, "area_m2": 0})["error"]["code"] == "VALIDATION_ERROR"
    zone = call(api, "POST", "/zones", 201, json=payload)
    assert zone["name"] == "Новая" and zone["area_m2"] == 18.5
    new_id = zone["id"]
    fresh = call(api, "GET", f"/zones/{new_id}")
    assert len(fresh["sensors"]) == len(fresh["equipment"]) == 2
    assert all(sensor["is_stale"] and sensor["value"] is None for sensor in fresh["sensors"])
    call(api, "POST", "/zones", 409, json=payload)
    call(api, "PATCH", f"/zones/{new_id}", json={"name": "Переименована"})
    call(api, "DELETE", f"/zones/{new_id}", 204)
    call(api, "GET", f"/zones/{new_id}", 404)
    assert call(api, "DELETE", "/zones/1", 409)["error"]["code"] == "HISTORY_EXISTS"

    crop = call(api, "GET", "/crops")["items"][0]
    new_crop = call(api, "POST", "/crops", 201, json={**{k: v for k, v in crop.items() if k != "id"}, "name": "Редис"})
    crop_path = f'/crops/{new_crop["id"]}'
    call(api, "PATCH", crop_path, json={"growth_days": 20})
    call(api, "DELETE", crop_path, 204)
    planting_payload = {"zone_id": 4, "crop_id": crop["id"], "quantity": 12}
    with ThreadPoolExecutor(max_workers=2) as executor:
        attempts = list(executor.map(lambda _: api.post("/api/v1/plantings", json=planting_payload), range(2)))
    assert sorted(result.status_code for result in attempts) == [201, 409]
    planting = next(result.json() for result in attempts if result.status_code == 201)
    path = f'/plantings/{planting["id"]}'
    call(api, "PATCH", f'/crops/{crop["id"]}', json={"yield_kg_m2": 4})
    counted = call(api, "PATCH", path, json={"quantity": 16})
    assert counted["quantity"] == 16 and counted["expected_kg"] == 120
    call(api, "DELETE", f'/crops/{crop["id"]}', 409)

    step(api)
    for total, waste in ((12, 2), (4, 1)):
        call(api, "POST", "/plantings/1/harvests", 201, json={"total_kg": total, "waste_kg": waste})
    call(api, "POST", "/plantings/1/harvests", 422, json={"total_kg": 3, "waste_kg": 4})
    finished = call(api, "POST", "/plantings/1/finish", json={})
    assert finished["status"] == "FINISHED"
    view = call(api, "GET", "/zones/1")
    assert view["planting"] is None and not any(unit["is_on"] for unit in view["equipment"])
    call(api, "POST", "/plantings/1/harvests", 409, json={"total_kg": 3, "waste_kg": 1})
    harvests = call(api, "GET", "/plantings/1/harvests")["items"]
    assert sum(row["good_kg"] for row in harvests) == 13
    assert sum(row["waste_kg"] for row in harvests) == 3


def test_partial_runtime_refill_and_alert_lifecycle(api):
    with connect() as db:
        # Keep the seed ledger immutable. Build the low-water fixture with a prior recorded use.
        run = db.execute("""
            INSERT INTO equipment_runs (equipment_id, planting_id, mode, started_at, ended_at, start_reason, end_reason)
            VALUES (1, 1, 'AUTO', '2026-01-01T07:00Z', '2026-01-01T07:59Z', 'FIXTURE', 'FIXTURE') RETURNING id
            """).fetchone()["id"]
        db.execute("SELECT consume_water(1, %s, 177, 'fixture-use', '2026-01-01T07:00Z')", (run,))
    step(api)
    assert call(api, "GET", "/resources")["water_l"] == 0
    with connect() as db:
        pump = db.execute("SELECT * FROM equipment_runs WHERE equipment_id = 1 ORDER BY id DESC LIMIT 1").fetchone()
        assert pump["ended_at"] - pump["started_at"] == timedelta(minutes=3)
    used = call(api, "GET", "/resources/movements", params=PERIOD)["items"]
    assert sorted(row["quantity"] for row in used if row["run_id"] == pump["id"]) == [0.015, 3]

    payload = {"operation_key": str(uuid4()), "quantity_l": 50}
    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(lambda _: call(api, "POST", "/resources/water/refill", json=payload), range(2)))
    assert results[0] == results[1] and results[0]["water_l"] == 50
    assert call(api, "POST", "/resources/water/refill", 409, json={**payload, "quantity_l": 49})["error"]["code"] == "IDEMPOTENCY_CONFLICT"

    call(api, "PUT", "/zones/1/scenario", json={"scenario": "SENSOR_OFFLINE"})
    step(api)
    step(api)
    params = {"zone_id": 1, "severity": "CRITICAL"}
    filtered = call(api, "GET", "/alerts", params=params)
    incident, = filtered["items"]
    assert filtered["total"] == 1
    assert incident["code"] == "SENSOR_OFFLINE_MOISTURE"
    ack = call(api, "POST", f'/alerts/{incident["id"]}/ack', json={})
    assert ack["status"] == "ACKNOWLEDGED"
    assert call(api, "POST", f'/alerts/{incident["id"]}/ack', json={}) == ack
    assert call(api, "GET", "/alerts", params=params)["total"] == 1
    off = call(api, "GET", "/zones/1")
    assert next(row for row in off["sensors"] if row["kind"] == "MOISTURE")["is_stale"]
    assert not off["equipment"][0]["is_on"]
    assert len(call(api, "GET", "/zones/1/readings", params={**PERIOD, "kind": "MOISTURE"})["items"]) == 2
    call(api, "PUT", "/zones/1/scenario", json={"scenario": "NORMAL"})
    step(api)
    assert call(api, "GET", "/alerts", params=params)["total"] == 0
    assert call(api, "GET", "/alerts", params={**params, "active_only": False})["items"][0]["status"] == "RESOLVED"
    call(api, "PUT", "/zones/1/scenario", json={"scenario": "SENSOR_OFFLINE"})
    step(api)
    assert call(api, "GET", "/alerts", params=params)["items"][0]["id"] != incident["id"]


def test_rollback_after_resource_ledger(api, monkeypatch):
    baseline = call(api, "GET", "/dashboard")
    call(api, "POST", "/simulation/step", 202, json={})
    original = worker.use_resources

    def fail_after_ledger(*args):
        original(*args)
        raise psycopg.DatabaseError("injected test failure")

    with monkeypatch.context() as injection:
        injection.setattr(worker, "use_resources", fail_after_ledger)
        with pytest.raises(psycopg.DatabaseError), connect() as db:
            worker.tick(db)
    actual = call(api, "GET", "/dashboard")
    assert actual["resources"] == baseline["resources"]
    assert actual["simulation"]["simulated_at"] == baseline["simulation"]["simulated_at"]
    assert actual["simulation"]["pending_step"]
    assert call(api, "GET", "/resources/movements", params=PERIOD)["total"] == 1
    with connect() as db:
        assert worker.tick(db)
    assert call(api, "GET", "/resources")["water_l"] == 175


def test_auto_manual_and_scenarios(api):
    call(api, "POST", "/simulation/mode", json={"mode": "RUNNING"})
    call(api, "POST", "/simulation/step", 409, json={})
    call(api, "POST", "/simulation/mode", json={"mode": "PAUSED"})
    step(api)
    area = call(api, "GET", "/zones/1")
    assert area["equipment"][0]["is_on"] and area["sensors"][1]["value"] > 35
    house = call(api, "GET", "/zones/2")
    assert house["equipment"][1]["is_on"] and house["sensors"][0]["value"] < 32
    assert 0.0417 in [row["quantity"] for row in call(api, "GET", "/resources/movements", params=PERIOD)["items"]
                      if row["zone_id"] == 2 and row["kind"] == "ENERGY_KWH"]
    for _ in range(10):
        step(api)
    assert not call(api, "GET", "/zones/1")["equipment"][0]["is_on"]
    assert not call(api, "GET", "/zones/2")["equipment"][1]["is_on"]
    water = call(api, "GET", "/resources")["water_l"]
    step(api)
    assert call(api, "GET", "/resources")["water_l"] == water

    call(api, "PUT", "/zones/1/scenario", json={"scenario": "DRY"})
    call(api, "PUT", "/zones/2/scenario", json={"scenario": "HOT"})
    step(api)
    assert call(api, "GET", "/zones/1")["equipment"][0]["is_on"]
    assert call(api, "GET", "/zones/2")["equipment"][1]["is_on"]
    mode = "/equipment/1/mode"
    command = "/equipment/1/command"
    call(api, "POST", command, 409, json={"command": "ON"})
    assert not call(api, "PATCH", mode, json={"mode": "MANUAL"})["is_on"]
    for _ in range(2):
        assert call(api, "POST", command, json={"command": "ON"})["is_on"]
    with connect() as db:
        count = db.execute("SELECT count(*) FROM equipment_runs WHERE equipment_id = 1 AND ended_at IS NULL").fetchone()
        assert count["count"] == 1
    step(api)
    assert not call(api, "POST", command, json={"command": "OFF"})["is_on"]
    call(api, "PUT", "/zones/1/scenario", json={"scenario": "SENSOR_OFFLINE"})
    step(api)
    assert call(api, "POST", command, 409, json={"command": "ON"})["error"]["code"] == "SENSOR_OFFLINE"


def test_golden_reports(api):
    with connect() as db:
        db.execute("""
            UPDATE simulation_state SET simulated_at = '2026-01-01T10:30Z';
            INSERT INTO equipment_runs (equipment_id, planting_id, mode, started_at, ended_at, start_reason, end_reason)
            VALUES (1, 1, 'AUTO', '2026-01-01T10:00Z', '2026-01-01T10:10Z', 'TEST', 'TEST'),
                   (2, 1, 'AUTO', '2026-01-01T10:05Z', '2026-01-01T10:15Z', 'TEST', 'TEST');
            SELECT consume_water(1, 1, 5, 'w1', '2026-01-01T10:00Z');
            SELECT consume_water(1, 1, 5, 'w2', '2026-01-01T10:05Z');
            CALL refill_water(1, 100, 'fixture-refill', '2026-01-01T10:00Z');
            INSERT INTO resource_movements (farm_id, run_id, kind, direction, quantity, unit_price, occurred_at, operation_key)
            VALUES (1, 1, 'ENERGY_KWH', 'USE', .025, 5, '2026-01-01T10:00Z', 'e1'),
                   (1, 1, 'ENERGY_KWH', 'USE', .025, 5, '2026-01-01T10:05Z', 'e2'),
                   (1, 2, 'ENERGY_KWH', 'USE', .0833, 5, '2026-01-01T10:05Z', 'e3'),
                   (1, 2, 'ENERGY_KWH', 'USE', .05, 5, '2026-01-01T10:30Z', 'outside');
            INSERT INTO harvests (planting_id, harvested_at, total_kg, waste_kg)
            VALUES (1, '2026-01-01T10:05Z', 12, 2), (1, '2026-01-01T10:10Z', 4, 1),
                   (1, '2026-01-01T09:30Z', 5, 0);
            INSERT INTO sensor_readings (sensor_id, planting_id, measured_at, value)
            VALUES (1, 1, '2026-01-01T10:00Z', 25), (2, 1, '2026-01-01T10:00Z', 60),
                   (1, 1, '2026-01-01T10:05Z', 25), (2, 1, '2026-01-01T10:05Z', 40),
                   (3, 2, '2026-01-01T10:00Z', 35);
            """)
    window = {"from": "2026-01-01T10:00Z", "to": "2026-01-01T10:30Z"}
    all_zones = call(api, "GET", "/reports/zones", params=window)
    assert all_zones["totals"]["out_of_range_pct"] == 40
    assert all_zones["items"][2]["out_of_range_pct"] is None
    filtered = call(api, "GET", "/reports/zones", params={**window, "zone_id": 1})
    assert len(filtered["items"]) == 1
    assert filtered["totals"] == {
        "water_l": 10, "energy_kwh": .1333, "resource_cost": 1.6665, "good_kg": 13, "waste_kg": 3,
        "pump_runtime_min": 10, "fan_runtime_min": 10, "readings_count": 4,
        "out_of_range_count": 1, "out_of_range_pct": 25,
    }
    cycle, = call(api, "GET", "/reports/plantings", params={**window, "zone_id": 1})["items"]
    assert cycle["good_kg"] == 18 and cycle["completion_pct"] == 12 and cycle["yield_kg_m2"] == .36

    overlap = call(api, "GET", "/reports/zones", params={
        "from": "2026-01-01T10:03Z", "to": "2026-01-01T10:07Z", "zone_id": 1,
    })["totals"]
    assert overlap["pump_runtime_min"] == 4 and overlap["fan_runtime_min"] == 2
    empty = call(api, "GET", "/reports/zones", params={
        "from": "2026-01-01T07:00Z", "to": "2026-01-01T07:30Z",
    })["totals"]
    assert empty["out_of_range_pct"] is None and empty["energy_kwh"] == empty["good_kg"] == 0


def test_replay_preserves_readings_and_resources(api):
    call(api, "POST", "/simulation/step", 202, json={})
    with connect() as db:
        with db.transaction(force_rollback=True):
            assert worker.tick(db)
            readings = db.execute("SELECT sensor_id, measured_at, value FROM sensor_readings ORDER BY sensor_id, measured_at").fetchall()
            uses = db.execute("SELECT kind, quantity, occurred_at FROM resource_movements ORDER BY id").fetchall()
        assert worker.tick(db)
        assert db.execute("SELECT sensor_id, measured_at, value FROM sensor_readings ORDER BY sensor_id, measured_at").fetchall() == readings
        assert db.execute("SELECT kind, quantity, occurred_at FROM resource_movements ORDER BY id").fetchall() == uses


def test_reading_limit_is_explicit(api):
    with connect() as db:
        db.execute("""
            INSERT INTO sensor_readings (sensor_id, planting_id, measured_at, value)
            SELECT 1, 1, '2026-01-01T08:00Z'::timestamptz + n * interval '1 second', 25
            FROM generate_series(1, 10000) AS n
            """)
    result = call(api, "GET", "/zones/1/readings", 422, params=PERIOD)
    assert result["error"]["code"] == "RANGE_TOO_LARGE"


@pytest.mark.parametrize(("statement", "error"), [
    ("UPDATE resource_balances SET water_l = -1", psycopg.errors.CheckViolation),
    ("UPDATE equipment SET mode = 'UNKNOWN' WHERE id = 1", psycopg.errors.CheckViolation),
    ("UPDATE sensor_readings SET value = 110 WHERE sensor_id = 2", psycopg.errors.CheckViolation),
    ("UPDATE plantings SET crop_id = 99999 WHERE id = 1", psycopg.errors.ForeignKeyViolation),
    ("UPDATE plantings SET zone_id = 1 WHERE id = 2", psycopg.errors.UniqueViolation),
    ("DELETE FROM resource_movements WHERE operation_key = 'seed-water'", psycopg.errors.CheckViolation),
])
def test_database_constraints(database, statement, error):
    with pytest.raises(error), connect() as db:
        db.execute(statement)
