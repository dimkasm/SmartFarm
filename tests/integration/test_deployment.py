"""Fresh and repeated installation, scoped worker readiness and restart checks."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from app.db import connect, open_connection
from app.worker_health import worker_ready
from scripts.migrate import ROOT, migrate
from scripts.seed import seed
from simulation.tick import tick
from simulation.worker import WORKER_LOCK, run_cycle


def snapshot():
    with connect(snapshot=True) as db:
        return db.execute("""
            SELECT farm_id, tick_no, simulated_at, pending_step, water_l,
                   (SELECT count(*) FROM sensor_readings) AS readings,
                   (SELECT count(*) FROM resource_movements) AS movements,
                   (SELECT count(*) FROM zones) AS zones,
                   (SELECT array_agg(name ORDER BY name) FROM schema_migrations) AS migrations
            FROM simulation_state JOIN resource_balances USING (farm_id)
            ORDER BY farm_id
            """).fetchall()


def test_repeated_startup_preserves_both_farms_and_pending_work(api):
    first = api.get("/api/v1/farm").json()["id"]
    second = api.post("/api/v1/farms", json={"name": "Север"}).json()["id"]
    scope = {"farm": second}
    refill = {"operation_key": str(uuid4()), "quantity_l": 50}
    assert api.post("/api/v1/resources/water/refill", json=refill, params=scope).status_code == 200
    assert api.post("/api/v1/simulation/step", json={}).status_code == 202
    with connect() as db:
        assert tick(db, first)
    assert api.post("/api/v1/simulation/step", json={}, params=scope).status_code == 202
    before = snapshot()
    assert before[0]["migrations"] == sorted(file.name for file in (ROOT / "sql/migrations").glob("*.sql"))
    assert (before[0]["readings"], before[0]["movements"], before[0]["zones"]) == (16, 5, 4)
    assert [(s["tick_no"], s["water_l"], s["pending_step"]) for s in before] == [(1, 175, False), (0, 50, True)]

    def restart():
        migrate()
        seed()

    with ThreadPoolExecutor(max_workers=2) as pool:
        starts = [pool.submit(restart) for _ in range(2)]
        for start in starts:
            start.result(timeout=20)
    assert snapshot() == before
    assert api.post("/api/v1/resources/water/refill", json=refill, params=scope).json()["water_l"] == 50
    assert snapshot() == before


def test_readiness_needs_current_leader_and_one_live_farm(api):
    first = api.get("/api/v1/farm").json()["id"]
    second = api.post("/api/v1/farms", json={"name": "Юг"}).json()["id"]
    with connect() as db:
        db.execute("UPDATE simulation_state SET heartbeat_at = clock_timestamp() WHERE farm_id = %s", (first,))
    assert not worker_ready()
    with open_connection(autocommit=True) as db:
        db.execute("SELECT pg_advisory_lock(%s)", (WORKER_LOCK,))
        assert not worker_ready()  # A previous leader's heartbeat must not count.
        run_cycle(db)
        assert worker_ready()
        db.execute("UPDATE simulation_state SET heartbeat_at = clock_timestamp() - interval '12 seconds'")
        assert not worker_ready()
        # The new farm can report readiness while the first farm is blocked.
        with db.transaction():
            assert not tick(db, second)
        assert worker_ready()
        db.execute("UPDATE simulation_state SET heartbeat_at = NULL WHERE farm_id = %s", (first,))
        assert worker_ready()
    assert not worker_ready()  # The leader stopped a moment ago.


def test_promoted_standby_cannot_reuse_previous_heartbeat(database):
    # The standby connection predates the last heartbeat of the original leader.
    with open_connection(autocommit=True) as standby, open_connection(autocommit=True) as leader:
        acquire = "SELECT pg_try_advisory_lock(%s) AS locked"
        assert leader.execute(acquire, (WORKER_LOCK,)).fetchone()["locked"]
        assert not standby.execute(acquire, (WORKER_LOCK,)).fetchone()["locked"]
        run_cycle(leader)
        assert worker_ready()
        leader.execute("SELECT pg_advisory_unlock(%s)", (WORKER_LOCK,))
        assert not worker_ready()
        assert standby.execute(acquire, (WORKER_LOCK,)).fetchone()["locked"]
        assert not worker_ready()  # No successful transaction under the new leader yet.
        run_cycle(standby)
        assert worker_ready()
