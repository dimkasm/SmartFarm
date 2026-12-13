"""SIM-06: deterministic retries plus a real two-process smoke test."""
import logging
import os
import subprocess
import sys
import time
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path

import psycopg
import pytest

from app.db import open_connection
from simulation import worker


class StopAfter:
    """Observe the scheduler without sleeping between transactions."""

    def __init__(self, polls):
        self.polls = polls
        self.waits = []

    def is_set(self):
        return len(self.waits) >= self.polls

    def wait(self, seconds):
        self.waits.append(seconds)
        return self.is_set()


def snapshot(db):
    return db.execute("""
        SELECT tick_no, simulated_at, heartbeat_at, pending_step,
               (SELECT water_l FROM resource_balances) AS water,
               (SELECT count(*) FROM sensor_readings) AS readings,
               (SELECT count(*) FROM resource_movements) AS movements
        FROM simulation_state
        """).fetchone()


def test_pause_and_run_cadence(database, caplog):
    caplog.set_level(logging.INFO, logger="simulation.worker")
    with open_connection(autocommit=True) as db:
        paused = StopAfter(2)
        worker.run(paused)
        state = snapshot(db)
        assert state["heartbeat_at"] is not None
        assert (state["tick_no"], state["water"], state["readings"]) == (0, 180, 8)
        assert paused.waits == [1, 1]
        db.execute("UPDATE simulation_state SET mode = 'RUNNING'")
        running = StopAfter(2)
        worker.run(running)
        assert running.waits == [2, 2]
        assert snapshot(db)["simulated_at"] == state["simulated_at"] + timedelta(minutes=10)
    assert "tick_no=1 simulated_at=2026-01-01T08:05:00+00:00" in caplog.text
    assert "tick_no=2 simulated_at=2026-01-01T08:10:00+00:00" in caplog.text
    assert caplog.text.count("duration_ms=") == 2


@pytest.mark.parametrize("failure", ["python", "connection"])
def test_failed_tick_reconnects_and_replays_once(database, monkeypatch, caplog, failure):
    caplog.set_level(logging.INFO, logger="simulation.worker")
    real_tick = worker.tick
    sessions = []
    before_retry = []

    def fail_once(db):
        sessions.append(db.info.backend_pid)
        if len(sessions) == 2:
            before_retry.append(snapshot(observer))
        advanced = real_tick(db)
        if len(sessions) == 1:
            if failure == "python":
                raise RuntimeError("private model payload")
            # Only terminate this worker's own session in the disposable test DB.
            db.execute("SELECT pg_terminate_backend(pg_backend_pid())")
        return advanced

    with open_connection(autocommit=True) as observer:
        observer.execute("UPDATE simulation_state SET pending_step = true")
        before = snapshot(observer)
        monkeypatch.setattr(worker, "tick", fail_once)
        stop = StopAfter(2)
        worker.run(stop)
        after = snapshot(observer)
    assert before_retry == [before]
    assert stop.waits == [1, 1]
    assert len(set(sessions)) == 2
    assert after["tick_no"] == 1 and not after["pending_step"]
    assert after["simulated_at"] == before["simulated_at"] + timedelta(minutes=5)
    assert (after["water"], after["readings"], after["movements"]) == (175, 16, 4)
    assert caplog.text.count("tick_no=1 ") == 1
    assert "retry_s=" in caplog.text and "private model payload" not in caplog.text


def test_repeated_outages_back_off_without_exposing_credentials(monkeypatch, caplog):
    def offline(**kwargs):
        raise psycopg.OperationalError("password=private-value")

    monkeypatch.setattr(worker, "open_connection", offline)
    stop = StopAfter(7)
    worker.run(stop)
    assert stop.waits == [1, 2, 4, 8, 16, 20, 20]
    assert "OperationalError" in caplog.text and "private-value" not in caplog.text


def test_termination_is_not_retried(database, monkeypatch):
    def exit_tick(db):
        raise SystemExit(17)

    monkeypatch.setattr(worker, "tick", exit_tick)
    with pytest.raises(SystemExit) as exc:
        worker.run(StopAfter(1))
    assert exc.value.code == 17


@contextmanager
def process(log):
    with log.open("w") as stream:
        child = subprocess.Popen(
            [sys.executable, "-m", "simulation.worker"], cwd=Path(__file__).resolve().parents[2],
            stdout=stream, stderr=subprocess.STDOUT,
        )
        try:
            yield child
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
                    raise


def eventually(check):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.05)
    pytest.fail("worker did not reach the expected state in 10 seconds")


@pytest.mark.skipif(os.name != "posix", reason="SIGTERM smoke for the Linux worker")
def test_live_leader_standby_and_restart(api, tmp_path):
    with open_connection(autocommit=True) as db, process(tmp_path / "leader.log") as leader:
        eventually(lambda: snapshot(db)["heartbeat_at"] is not None)
        first = snapshot(db)
        standby_log = tmp_path / "standby.log"
        with process(standby_log) as standby:
            eventually(lambda: "standby" in standby_log.read_text())
            eventually(lambda: snapshot(db)["heartbeat_at"] > first["heartbeat_at"])
            assert snapshot(db)["tick_no"] == 0
            assert api.post("/api/v1/simulation/step", json={}).status_code == 202
            eventually(lambda: snapshot(db)["tick_no"] == 1)
            stepped = snapshot(db)
            assert not stepped["pending_step"]
            assert (stepped["water"], stepped["readings"], stepped["movements"]) == (175, 16, 4)
            assert "tick_no=" not in standby_log.read_text()

            leader.terminate()
            assert leader.wait(timeout=5) == 0
            eventually(lambda: snapshot(db)["heartbeat_at"] > stepped["heartbeat_at"])
            assert standby.poll() is None
            assert snapshot(db)["simulated_at"] == stepped["simulated_at"]
            assert api.post("/api/v1/simulation/step", json={}).status_code == 202
            eventually(lambda: snapshot(db)["tick_no"] == 2)
            assert snapshot(db)["water"] == 170
        assert standby.returncode == 0
        assert "tick_no=2 " in standby_log.read_text()
        stopped = snapshot(db)
        with process(tmp_path / "restart.log") as restarted:
            eventually(lambda: snapshot(db)["heartbeat_at"] > stopped["heartbeat_at"])
            resumed = snapshot(db)
            assert resumed == {**stopped, "heartbeat_at": resumed["heartbeat_at"]}
        assert restarted.returncode == 0


def test_standby_does_not_consume_pending_step_or_write_heartbeat(database):
    with open_connection(autocommit=True) as db:
        db.execute("SELECT pg_advisory_lock(%s)", (worker.WORKER_LOCK,))
        db.execute("UPDATE simulation_state SET pending_step = true")
        before = snapshot(db)
        worker.run(StopAfter(2))
        assert snapshot(db) == before


@pytest.mark.skipif(os.name != "posix", reason="SIGTERM smoke for the Linux worker")
def test_sigterm_while_another_transaction_holds_state(database, tmp_path):
    with open_connection(autocommit=True) as db, open_connection() as owner:
        db.execute("UPDATE simulation_state SET pending_step = true")
        before = snapshot(db)
        owner.execute("SELECT * FROM simulation_state FOR UPDATE")

        def waiting_for_state():
            return db.execute("""
                SELECT EXISTS (SELECT FROM pg_stat_activity
                    WHERE datname = current_database() AND %s = ANY(pg_blocking_pids(pid))) AS waiting
                """, (owner.info.backend_pid,)).fetchone()["waiting"]

        with process(tmp_path / "blocked.log") as child:
            eventually(waiting_for_state)
            child.terminate()
            assert child.wait(timeout=5) == 0
        assert snapshot(db) == before
