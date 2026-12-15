"""E01/E02: real FastAPI requests, including the PostgreSQL zone trigger."""

import psycopg

from app.api import farm
from app.db import connect

API = "/api/v1"
ZONE = {"greenhouse_id": 1, "name": "  О'Брайен  ", "area_m2": 1.125}


def test_farm_batches_zones_and_keeps_empty_houses(api, monkeypatch):
    with connect() as db:
        db.execute("INSERT INTO greenhouses (farm_id, name) VALUES (1, 'Пустая')")

    queries = []
    execute = psycopg.Connection.execute

    def track(db, query, *args, **kwargs):
        if str(query).lstrip().upper().startswith("SELECT"):
            queries.append(query)
        return execute(db, query, *args, **kwargs)

    monkeypatch.setattr(psycopg.Connection, "execute", track)
    houses = api.get(f"{API}/farm").json()["greenhouses"]
    assert [[z["name"] for z in h["zones"]] for h in houses] == [["A", "B"], ["C", "D"], []]
    assert all(z["greenhouse_id"] == h["id"] for h in houses for z in h["zones"])
    assert 0 < len(queries) <= 3


def test_zone_crud_and_reading_only_history(api):
    zones = f"{API}/zones"
    assert api.post(zones, json={**ZONE, "greenhouse_id": 9999}).status_code == 404
    for changes in ({"name": "  "}, {"name": "A\x00B"}, {"name": "X" * 101},
                    {"area_m2": "1"}, {"area_m2": True}, {"area_m2": .00001}):
        response = api.post(zones, json={**ZONE, **changes})
        assert response.status_code == 422 and response.json()["error"]["code"] == "VALIDATION_ERROR"
    created = api.post(zones, json=ZONE)
    assert created.status_code == 201
    zone = created.json()
    assert zone == {**ZONE, "id": zone["id"], "name": "О'Брайен", "active_planting_id": None}
    duplicate = api.post(zones, json=ZONE)
    assert duplicate.status_code == 409 and duplicate.json()["error"]["code"] == "DUPLICATE_NAME"
    path = f"{zones}/{zone['id']}"
    details = api.get(path).json()
    assert {s["kind"] for s in details["sensors"]} == {"TEMP", "MOISTURE"}
    assert {e["kind"] for e in details["equipment"]} == {"PUMP", "FAN"}
    assert api.patch(path, json={"area_m2": .0001}).json()["area_m2"] == .0001
    deleted = api.delete(path)
    assert deleted.status_code == 204 and deleted.content == b""
    assert api.delete(path).status_code == 404

    # D has no planting but does have seed readings. Renaming is still allowed.
    assert api.patch(f"{zones}/4", json={"name": "Д"}).status_code == 200
    assert api.patch(f"{zones}/4", json={"area_m2": 30}).status_code == 200
    response = api.delete(f"{zones}/4")
    assert response.status_code == 409 and response.json()["error"]["code"] == "HISTORY_EXISTS"


def test_zone_trigger_rolls_back_with_request(api, monkeypatch):
    def counts(db):
        return db.execute("""
            SELECT (SELECT count(*) FROM zones) AS zones, (SELECT count(*) FROM zone_state) AS states,
                   (SELECT count(*) FROM sensors) AS sensors, (SELECT count(*) FROM equipment) AS units
            """).fetchone()

    with connect() as db:
        before = counts(db)

    def fail_after_insert(db, row_id, farm_id):
        assert counts(db) == {"zones": 5, "states": 5, "sensors": 10, "units": 10}
        raise psycopg.errors.CheckViolation("injected after zone_init")

    monkeypatch.setattr(farm, "zone_by_id", fail_after_insert)
    result = api.post(f"{API}/zones", json=ZONE)
    assert result.status_code == 422 and "injected" not in result.text
    with connect() as db:
        assert counts(db) == before


def test_crop_partial_changes_validate_the_merged_record(api):
    crops = f"{API}/crops"
    fields = api.get(crops).json()["items"][0]
    del fields["id"]
    payload = {**fields, "name": "Укроп"}
    response = api.post(crops, json=payload)
    assert response.status_code == 201
    crop = response.json()
    path = f"{crops}/{crop['id']}"
    for changes in ({}, {"name": None}, {"temp_target": crop["temp_max"]},
                    {"moisture_max": 101}, {"growth_days": 0}, {"yield_kg_m2": "5"}):
        assert api.patch(path, json=changes).status_code == 422
    updated = api.patch(path, json={"temp_max": 29})
    assert updated.json() == {**crop, "temp_max": 29}
    assert api.delete(path).status_code == 204
    assert api.patch(path, json={"growth_days": 1}).status_code == 404
    in_use = api.delete(f"{crops}/1")
    assert in_use.status_code == 409 and in_use.json()["error"]["code"] == "HISTORY_EXISTS"


def test_farm_needs_simulation_state(api):
    with connect() as db:
        db.execute("DELETE FROM simulation_state")
    for result in (api.get(f"{API}/farm"), api.post(f"{API}/zones", json=ZONE)):
        assert result.status_code == 503 and result.json()["error"]["code"] == "DB_UNAVAILABLE"
