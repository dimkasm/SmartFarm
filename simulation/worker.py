import logging
import signal
from threading import Event
from time import gmtime, monotonic

import psycopg

from app.db import open_connection
from app.settings import database_url
from simulation.tick import tick

INTERVAL = 2
POLL_INTERVAL = 1
MAX_BACKOFF = 20
WORKER_LOCK = 161803399
WORKER_READY_NAME = "smartfarm-worker:ready"
logger = logging.getLogger(__name__)


def _error_code(error):
    # Connection messages and SQL arguments may contain credentials or user data.
    return getattr(error, "sqlstate", None) or type(error).__name__


def _acquire(db, stop):
    """Elect one leader per database. Standbys do not touch clocks or heartbeats."""
    db.execute("SET application_name = 'smartfarm-worker:starting'")
    standby = False
    while not stop.is_set():
        if db.execute("SELECT pg_try_advisory_lock(%s) AS acquired", (WORKER_LOCK,)).fetchone()["acquired"]:
            # Set once in autocommit. The first statement of each tick still
            # locks that farm's state, without stalling all farms on a busy row.
            db.execute("SET lock_timeout = '250ms'")
            logger.info("Simulation worker active")
            return True
        if not standby:
            logger.info("Simulation worker on standby")
            standby = True
        stop.wait(POLL_INTERVAL)
    return False


def run_cycle(db, stop=None):
    """Run on an autocommit connection; each farm commits or rolls back separately."""
    for farm in db.execute("SELECT farm_id FROM simulation_state ORDER BY farm_id"):
        if stop is not None and stop.is_set():
            return
        farm_id = farm["farm_id"]
        started = monotonic()
        try:
            with db.transaction():
                advanced = tick(db, farm_id)
                if advanced:
                    state = db.execute("""
                        SELECT tick_no, simulated_at FROM simulation_state WHERE farm_id = %s
                        """, (farm_id,)).fetchone()
        except Exception as error:
            # LockNotAvailable, deadlocks, statement timeouts and model errors
            # can be local to one farm. Lose the session only if it is broken.
            if db.closed or db.broken:
                raise
            logger.warning("Simulation transaction failed farm_id=%d error=%s", farm_id, _error_code(error))
            continue
        # A standby can be older than the last heartbeat of the previous
        # leader. Mark this session only after its own first successful commit,
        # including a heartbeat-only transaction on a paused farm.
        if db.info.parameter_status("application_name") != WORKER_READY_NAME:
            db.execute("SELECT set_config('application_name', %s, false)", (WORKER_READY_NAME,))
        if not advanced:
            continue
        logger.info("Simulation farm_id=%d tick_no=%d simulated_at=%s duration_ms=%.1f",
                    farm_id, state["tick_no"], state["simulated_at"].isoformat(), (monotonic() - started) * 1000)


def run(stop):
    delay = POLL_INTERVAL
    while not stop.is_set():
        try:
            with open_connection(autocommit=True) as db:
                if not _acquire(db, stop):
                    return
                while not stop.is_set():
                    run_cycle(db, stop)
                    delay = POLL_INTERVAL
                    stop.wait(INTERVAL)
        except psycopg.Error as error:
            if stop.is_set():
                return
            logger.warning("Simulation connection failed error=%s retry_s=%d", _error_code(error), delay)
            stop.wait(delay)
            delay = min(delay * 2, MAX_BACKOFF)


if __name__ == "__main__":
    logging.Formatter.converter = gmtime
    logging.basicConfig(level=logging.INFO, format="%(asctime)sZ %(levelname)s %(message)s",
                        datefmt="%Y-%m-%dT%H:%M:%S")
    database_url()  # A configuration error is not a transient connection failure.
    stop = Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    run(stop)
