"""E09: concurrent HTTP commands and a real tick on the non-default farm."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Barrier
from uuid import uuid4

from app.db import connect
from simulation.tick import tick


def test_tick_refill_finish_and_manual_are_serialized_per_farm(api):
    first_before = api.get("/api/v1/dashboard").json()
    created = api.post("/api/v1/farms", json={"name": "Параллельная"})
    assert created.status_code == 201
    farm_id = created.json()["id"]

    def request(method, path, status=200, **kwargs):
        result = api.request(method, f"/api/v1{path}", params={"farm": farm_id}, **kwargs)
        assert result.status_code == status, (path, result.status_code, result.text)
        return result.json()

    def advance():
        with connect() as db:
            return tick(db, farm_id)

    house = request("POST", "/greenhouses", 201, json={
        "name": "Теплица 1", "area_m2": 30, "zones": [{"name": "A", "area_m2": 30}],
    })
    zone_id = house["zones"][0]["id"]
    request("POST", "/resources/water/refill", json={"quantity_l": 200, "operation_key": str(uuid4())})
    request("POST", "/simulation/step", 202, json={})
    assert advance()  # A new zone has no fresh sensors until its first tick.
    zone = request("GET", f"/zones/{zone_id}")
    pump = next(item for item in zone["equipment"] if item["kind"] == "PUMP")
    path = f'/equipment/{pump["id"]}'
    request("PATCH", f"{path}/mode", json={"mode": "MANUAL"})
    crop = next(item for item in api.get("/api/v1/crops").json()["items"] if item["name"] == "Томаты")
    expected_water = Decimal(200)

    with ThreadPoolExecutor(max_workers=5) as pool:
        for index in range(20):
            planting = request("POST", "/plantings", 201, json={
                "zone_id": zone_id, "crop_id": crop["id"], "quantity": 1,
            })
            assert request("POST", f"{path}/command", json={"command": "ON"})["is_on"]
            key = str(uuid4())
            refill = {"operation_key": key, "quantity_l": 1.25}
            pending = request("POST", "/simulation/step", 202, json={})
            assert pending["pending_step"] and pending["tick_no"] == index + 1
            barrier = Barrier(5, timeout=10)

            def together(function, *args, **kwargs):
                barrier.wait()
                return function(*args, **kwargs)

            # The worker may lawfully run either before or after OFF / finish.
            step = pool.submit(together, advance)
            stop = pool.submit(together, request, "POST", f"{path}/command", json={"command": "OFF"})
            finish = pool.submit(together, request, "POST", f'/plantings/{planting["id"]}/finish', json={})
            retries = [pool.submit(together, request, "POST", "/resources/water/refill", json=refill)
                       for _ in range(2)]
            assert step.result(timeout=20)
            assert not stop.result()["is_on"]
            assert finish.result()["status"] == "FINISHED"
            first, second = [future.result() for future in retries]
            assert first["movement_id"] == second["movement_id"]
            assert first["quantity_l"] == second["quantity_l"] == 1.25

            with connect() as db:
                state = db.execute("SELECT * FROM simulation_state WHERE farm_id = %s", (farm_id,)).fetchone()
                assert not state["pending_step"] and state["tick_no"] == index + 2
                run, = db.execute("""
                    SELECT id, started_at, ended_at FROM equipment_runs
                    WHERE equipment_id = %s AND planting_id = %s
                    """, (pump["id"], planting["id"])).fetchall()
                duration = run["ended_at"] - run["started_at"]
                assert duration in (timedelta(0), timedelta(minutes=5))
                movements = db.execute("""
                    SELECT kind, quantity FROM resource_movements WHERE farm_id = %s AND run_id = %s ORDER BY kind
                    """, (farm_id, run["id"])).fetchall()
                assert movements == ([
                    {"kind": "ENERGY_KWH", "quantity": Decimal("0.025")},
                    {"kind": "WATER_L", "quantity": Decimal(5)},
                ] if duration else [])
                expected_water += Decimal("1.25") - (5 if duration else 0)
                balance = db.execute("SELECT water_l FROM resource_balances WHERE farm_id = %s",
                                     (farm_id,)).fetchone()
                assert balance["water_l"] == expected_water
                assert not db.execute("SELECT manual_requested FROM equipment WHERE id = %s",
                                      (pump["id"],)).fetchone()["manual_requested"]

    assert api.get("/api/v1/dashboard").json() == first_before
    with connect() as db:
        readings = db.execute("""
            SELECT count(*) AS n FROM sensor_readings r JOIN sensors s ON s.id = r.sensor_id
            WHERE s.zone_id = %s
            """, (zone_id,)).fetchone()
        assert readings["n"] == 42  # Two sensors, 1 setup step + 20 races.
        refills = db.execute("""
            SELECT count(*) AS n FROM resource_movements WHERE farm_id = %s AND direction = 'REFILL'
            """, (farm_id,)).fetchone()
        assert refills["n"] == 21
