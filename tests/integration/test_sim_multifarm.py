"""FR-014: independent clocks and a shared tank per farm, not per greenhouse."""
from datetime import timedelta
from uuid import uuid4

import pytest

from app.db import connect, open_connection
from simulation import worker
from simulation.tick import tick


def post(api, path, body, status, farm_id=None):
    response = api.post(f"/api/v1/{path}", json=body, params={"farm": farm_id} if farm_id else {})
    assert response.status_code == status, response.text
    return response.json()


def second_farm(api):
    return post(api, "farms", {"name": "Южная"}, 201)["id"]


def dry_house(api, farm_id, name):
    house = post(api, "greenhouses", {
        "name": name, "area_m2": 10, "zones": [{"name": "A", "area_m2": 10}],
    }, 201, farm_id)
    zone_id = house["zones"][0]["id"]
    post(api, "plantings", {"zone_id": zone_id, "crop_id": 1, "quantity": 10}, 201, farm_id)
    assert api.put(f"/api/v1/zones/{zone_id}/scenario", params={"farm": farm_id},
                   json={"scenario": "DRY"}).status_code == 200
    return zone_id


def states(db):
    return {r["farm_id"]: r for r in db.execute("""
        SELECT s.farm_id, s.tick_no, s.simulated_at, s.pending_step, s.heartbeat_at, b.water_l
        FROM simulation_state s LEFT JOIN resource_balances b ON b.farm_id = s.farm_id
        ORDER BY s.farm_id
        """)}


def test_two_greenhouses_share_a_tank_but_not_the_other_farms_water(api):
    farm = second_farm(api)
    a, b = [dry_house(api, farm, f"Теплица {n}") for n in (1, 2)]
    refill = {"operation_key": str(uuid4()), "quantity_l": 8}
    assert post(api, "resources/water/refill", refill, 200, farm)["water_l"] == 8
    for farm_id in (1, farm):
        assert post(api, "simulation/step", {}, 202, farm_id)["pending_step"]
    with open_connection(autocommit=True) as db:
        initial = states(db)
        worker.run_cycle(db)
        after = states(db)
        assert all(r["tick_no"] == 1 and not r["pending_step"] for r in after.values())
        assert all(after[i]["simulated_at"] - initial[i]["simulated_at"] == timedelta(minutes=5) for i in after)
        assert after[1]["water_l"] == 175 and after[farm]["water_l"] == 0
        # The previous (lower-ID) farm still has its own running pump.
        assert db.execute("SELECT is_on FROM v_equipment WHERE id = 1").fetchone()["is_on"]
        runs = db.execute("""
            SELECT e.zone_id, r.end_reason, r.ended_at - r.started_at AS duration, m.quantity, m.operation_key
            FROM equipment_runs r JOIN equipment e ON e.id = r.equipment_id
            JOIN resource_movements m ON m.run_id = r.id
            WHERE m.farm_id = %s AND m.kind = 'WATER_L' ORDER BY e.zone_id
            """, (farm,)).fetchall()
        assert [(r["zone_id"], r["quantity"], r["duration"]) for r in runs] == [
            (a, 5, timedelta(minutes=5)), (b, 3, timedelta(minutes=3)),
        ]
        assert all(r["end_reason"] == "WATER_EMPTY" and r["operation_key"].startswith(f"{farm}:1:") for r in runs)
        assert db.execute("SELECT farm_id FROM alerts WHERE code='WATER_EMPTY'").fetchall() == [{"farm_id": farm}]

        # A retry returns the new current balance, never a second refill.
        assert post(api, "resources/water/refill", refill, 200, farm)["water_l"] == 0
        post(api, "resources/water/refill", {"operation_key": str(uuid4()), "quantity_l": 20}, 200, farm)
        assert api.put(f"/api/v1/zones/{a}/scenario", params={"farm": farm},
                       json={"scenario": "SENSOR_OFFLINE"}).status_code == 200
        post(api, "simulation/step", {}, 202, farm)
        worker.run_cycle(db)
        final = states(db)
        assert final[1] == {**after[1], "heartbeat_at": final[1]["heartbeat_at"]}
        assert final[farm]["water_l"] == 15 and final[farm]["tick_no"] == 2
        assert db.execute("""
            SELECT s.kind FROM sensor_readings r JOIN sensors s ON s.id = r.sensor_id
            WHERE s.zone_id = %s AND r.measured_at = %s
            """, (a, final[farm]["simulated_at"])).fetchall() == [{"kind": "TEMP"}]
        assert db.execute("""
            SELECT farm_id, zone_id FROM alerts WHERE code='SENSOR_OFFLINE_MOISTURE'
            """).fetchall() == [{"farm_id": farm, "zone_id": a}]


@pytest.mark.parametrize("problem", ["balance", "zone", "lock", "after_writes"])
def test_failed_farm_rolls_back_without_blocking_healthy_farm(api, problem, monkeypatch, caplog):
    other = second_farm(api)
    dry_house(api, other, "Южная 1")
    post(api, "resources/water/refill", {"operation_key": str(uuid4()), "quantity_l": 20}, 200, other)
    for farm_id in (1, other):
        post(api, "simulation/step", {}, 202, farm_id)
    with open_connection(autocommit=True) as db:
        before = states(db)
        if problem == "balance":
            db.execute("DELETE FROM resource_balances WHERE farm_id = 1")
        if problem == "zone":
            zone = db.execute("DELETE FROM zone_state WHERE zone_id = 2 RETURNING *").fetchone()
        with open_connection() as blocker, monkeypatch.context() as injection:
            if problem == "lock":
                blocker.execute("SELECT * FROM simulation_state WHERE farm_id = 1 FOR UPDATE")
                db.execute("SET lock_timeout = '100ms'")
            if problem == "after_writes":
                real_tick = worker.tick

                def fail_after_writes(conn, farm_id):
                    advanced = real_tick(conn, farm_id)
                    if farm_id == 1:
                        raise RuntimeError("private payload")
                    return advanced

                injection.setattr(worker, "tick", fail_after_writes)
            worker.run_cycle(db)
        middle = states(db)
        assert middle[1] == {**before[1], "water_l": None if problem == "balance" else 180}
        assert middle[other]["tick_no"] == 1 and middle[other]["water_l"] == 15
        assert middle[other]["heartbeat_at"] and not middle[other]["pending_step"]
        assert db.execute("SELECT count(*) FROM resource_movements WHERE farm_id = 1").fetchone()["count"] == 1
        assert "farm_id=1" in caplog.text and "private payload" not in caplog.text

        # Repair the deliberately broken fixture, with the original pending request still queued.
        if problem == "balance":
            db.execute("INSERT INTO resource_balances (farm_id, water_l) VALUES (1, 180)")
        if problem == "zone":
            db.execute("""
                INSERT INTO zone_state (zone_id, temperature_c, moisture_pct, scenario, scenario_applied)
                VALUES (%(zone_id)s, %(temperature_c)s, %(moisture_pct)s, %(scenario)s, %(scenario_applied)s)
                """, zone)
        worker.run_cycle(db)
        recovered = states(db)
        assert recovered[1]["tick_no"] == 1 and recovered[1]["water_l"] == 175
        assert recovered[other] == {**middle[other], "heartbeat_at": recovered[other]["heartbeat_at"]}


def test_idle_equipment_reads_are_batched_for_many_zones(database):
    """Count application SELECTs on a real connection, not SQL executed by the DB triggers."""
    class ObservedConnection:
        def __init__(self, conn):
            self.conn = conn
            self.selects = 0

        def execute(self, query, *args):
            if query.lstrip().upper().startswith("SELECT"):
                self.selects += 1
            return self.conn.execute(query, *args)

    def count_reads(db, extra_zones):
        with db.transaction(force_rollback=True):
            db.execute("""
                INSERT INTO zones (greenhouse_id, name, area_m2)
                SELECT 1, 'seed-extra-' || n, 1 FROM generate_series(1, %s) AS n
                """, (extra_zones,))
            db.execute("UPDATE equipment SET mode='MANUAL'")
            db.execute("UPDATE simulation_state SET pending_step=true")
            observed = ObservedConnection(db)
            assert tick(observed, 1)
            assert db.execute("SELECT count(*) FROM sensor_readings").fetchone()["count"] == 16 + 2 * extra_zones
            return observed.selects

    with connect() as db:
        small = count_reads(db, 0)
        large = count_reads(db, 16)
        print(f"SIM SELECTs: 4 zones={small}, 20 zones={large}")
        assert large == small <= 10
