"""E02/E09/E11: planting snapshots, transaction boundaries and harvest history."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Barrier

import psycopg

from app.api import plantings
from app.db import connect
from simulation.tick import tick

PATH = "/api/v1/plantings"
PLANT = {"crop_id": 1, "zone_id": 4, "quantity": 12}


def test_concurrent_creation_snapshots_and_second_cycle(api):
    ready = Barrier(2, timeout=10)

    def plant(_):
        ready.wait()
        return api.post(PATH, json=PLANT)

    with ThreadPoolExecutor(max_workers=2) as pool:
        created, rejected = sorted(pool.map(plant, range(2)), key=lambda r: r.status_code)
    assert created.status_code == 201
    assert rejected.status_code == 409 and rejected.json()["error"]["code"] == "ZONE_OCCUPIED"
    old = created.json()
    assert old["area_m2_snapshot"] == 40 and old["expected_kg"] == 120
    assert old["expected_at"].startswith("2026-04-01T08:00:00")
    path = f"{PATH}/{old['id']}"
    changes = {"growth_days": 1, "yield_kg_m2": 2.5, "temp_target": 24, "moisture_target": 64}
    assert api.patch("/api/v1/crops/1", json=changes).status_code == 200
    assert api.patch(path, json={"quantity": 33}).json() == {**old, "quantity": 33}
    finished = api.post(f"{path}/finish", json={}).json()
    assert finished["status"] == "FINISHED" and finished["finished_at"] == old["planted_at"]
    for result in (api.patch(path, json={"quantity": 1}), api.post(f"{path}/finish", json={})):
        assert result.status_code == 409 and result.json()["error"]["code"] == "INVALID_STATE"

    current = api.post(PATH, json=PLANT).json()
    assert current["expected_at"].startswith("2026-01-02T08:00:00")
    assert current["expected_kg"] == 100 and current["temp_target"] == 24 and current["moisture_target"] == 64
    for row in (finished, current):
        assert api.get(PATH, params={"zone_id": 4, "status": row["status"]}).json() == {"items": [row]}


def test_model_clock_limits_at_crop_write_and_planting(api):
    days_left = (date.max - date(2026, 1, 1)).days
    path = "/api/v1/crops"
    fields = api.get(path).json()["items"][0]
    del fields["id"]
    payload = {**fields, "name": "Новая", "growth_days": days_left + 1}
    assert api.post(path, json=payload).status_code == 422
    assert api.patch(f"{path}/1", json={"growth_days": 2**31 - 1}).status_code == 422
    assert api.patch(f"{path}/1", json={"growth_days": days_left}).status_code == 200
    # A previously valid duration can fall outside the API calendar as model time advances.
    with connect() as db:
        db.execute("UPDATE simulation_state SET simulated_at = simulated_at + interval '1 day'")
    result = api.post(PATH, json=PLANT)
    assert result.status_code == 422 and result.json()["error"]["code"] == "VALIDATION_ERROR"
    assert api.get(PATH, params={"zone_id": 4}).json() == {"items": []}
    assert api.patch(f"{path}/1", json={"growth_days": days_left - 1}).status_code == 200
    assert api.post(PATH, json=PLANT).json()["expected_at"].startswith("9999-12-31T08:00:00")


def test_harvest_validation_and_unknown_references(api):
    for changes in ({"zone_id": 9999}, {"crop_id": 9999}):
        assert api.post(PATH, json={**PLANT, **changes}).status_code == 404
    assert api.get(f"{PATH}/9999/harvests").status_code == 404
    assert api.post(f"{PATH}/9999/finish", json={}).status_code == 404
    for quantity in (0, 1.5, True, 2**31):
        assert api.patch(f"{PATH}/1", json={"quantity": quantity}).status_code == 422
    harvests = f"{PATH}/1/harvests"
    for total, waste in ((0, 0), (1, -1), (1, 2), (1, "0"), ("1", 0), (1.12345, 0)):
        result = api.post(harvests, json={"total_kg": total, "waste_kg": waste})
        assert result.status_code == 422 and result.json()["error"]["code"] == "VALIDATION_ERROR"
    assert api.get(harvests).json() == {"items": []}


def test_finish_failure_reverts_status_manual_commands_and_runs(api, monkeypatch):
    path = f"{PATH}/1"
    harvests = f"{path}/harvests"
    unit = "/api/v1/equipment/1"
    assert api.patch(f"{unit}/mode", json={"mode": "MANUAL"}).status_code == 200
    assert api.post(f"{unit}/command", json={"command": "ON"}).json()["is_on"]
    item = api.post(harvests, json={"total_kg": 1.125, "waste_kg": 1.125})
    assert item.status_code == 201 and item.json()["good_kg"] == 0
    before = api.get("/api/v1/zones/1").json()
    find = plantings.find_planting

    def fail_after_call(*args, **kwargs):
        row = find(*args, **kwargs)
        if row["status"] == "FINISHED":
            raise psycopg.errors.CheckViolation("injected after finish_planting")
        return row

    with monkeypatch.context() as injection:
        injection.setattr(plantings, "find_planting", fail_after_call)
        assert api.post(f"{path}/finish", json={}).status_code == 422
    assert api.get("/api/v1/zones/1").json() == before
    assert api.post(f"{path}/finish", json={}).json()["status"] == "FINISHED"
    after = api.get("/api/v1/zones/1").json()
    assert after["planting"] is None
    assert all(not e["is_on"] and not e["manual_requested"] for e in after["equipment"])
    assert api.get(harvests).json() == {"items": [item.json()]}
    rejected = api.post(harvests, json={"total_kg": 1, "waste_kg": 0})
    assert rejected.status_code == 409 and rejected.json()["error"]["code"] == "INVALID_STATE"


def test_worker_and_finish_serialize_twenty_cycles(api):
    equipment = api.get("/api/v1/zones/4").json()["equipment"]
    fan = next(item for item in equipment if item["kind"] == "FAN")
    unit = f"/api/v1/equipment/{fan['id']}"
    assert api.patch(f"{unit}/mode", json={"mode": "MANUAL"}).status_code == 200
    ready = Barrier(2, timeout=10)

    def advance():
        ready.wait()
        with connect() as db:
            return tick(db)

    with ThreadPoolExecutor(max_workers=1) as pool:
        for _ in range(20):
            planting = api.post(PATH, json=PLANT).json()
            assert api.post(f"{unit}/command", json={"command": "ON"}).json()["is_on"]
            assert api.post("/api/v1/simulation/step", json={}).status_code == 202
            worker = pool.submit(advance)
            ready.wait()
            result = api.post(f"{PATH}/{planting['id']}/finish", json={})
            assert worker.result(timeout=20)
            assert result.status_code == 200 and result.json()["status"] == "FINISHED"

    assert api.get("/api/v1/simulation").json()["tick_no"] == 20
    with connect() as db:
        runs = db.execute("""
            SELECT count(*) AS total,
                   count(*) FILTER (WHERE r.ended_at = p.finished_at AND r.end_reason = 'PLANTING_FINISHED') AS closed
            FROM equipment_runs r JOIN plantings p ON p.id = r.planting_id
            WHERE r.equipment_id = %s
            """, (fan["id"],)).fetchone()
        assert runs == {"total": 20, "closed": 20}
