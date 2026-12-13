import logging
import signal
from threading import Event
from time import gmtime, monotonic

import psycopg

from app.db import open_connection
from app.settings import database_url
from simulation.tick import tick

POLL_INTERVAL = 1
RUN_INTERVAL = 2
MAX_BACKOFF = 20
WORKER_LOCK = 161803399
logger = logging.getLogger(__name__)


def _acquire(db, stop):
    # This is a session lock. A standby must not tick or refresh the heartbeat.
    standby = False
    while not stop.is_set():
        if db.execute("SELECT pg_try_advisory_lock(%s) AS acquired", (WORKER_LOCK,)).fetchone()["acquired"]:
            # Bound a blocked row lock during shutdown. Set this in autocommit
            # so SELECT ... FOR UPDATE is still the first query of every tick.
            db.execute("SET lock_timeout = '3s'")
            logger.info("Simulation worker active")
            return True
        if not standby:
            logger.info("Simulation worker on standby")
            standby = True
        stop.wait(POLL_INTERVAL)
    return False


def _poll(db):
    started = monotonic()
    with db.transaction():
        if not tick(db):
            return POLL_INTERVAL
        # Capture the locked state, but log success only after commit.
        state = db.execute("SELECT tick_no, simulated_at, mode FROM simulation_state").fetchone()
    logger.info("Simulation tick_no=%d simulated_at=%s duration_ms=%.1f",
                state["tick_no"], state["simulated_at"].isoformat(), (monotonic() - started) * 1000)
    return RUN_INTERVAL if state["mode"] == "RUNNING" else POLL_INTERVAL


def run(stop):
    delay = POLL_INTERVAL
    while not stop.is_set():
        try:
            with open_connection(autocommit=True) as db:
                if not _acquire(db, stop):
                    return
                while not stop.is_set():
                    interval = _poll(db)
                    delay = POLL_INTERVAL
                    stop.wait(interval)
        except Exception as error:
            # The transaction and session have ended. Retry from durable state;
            # never expose connection strings, SQL parameters or model inputs.
            if stop.is_set():
                return
            code = error.sqlstate if isinstance(error, psycopg.Error) else None
            logger.warning("Simulation cycle failed error=%s retry_s=%d", code or type(error).__name__, delay)
            stop.wait(delay)
            delay = min(delay * 2, MAX_BACKOFF)


if __name__ == "__main__":
    logging.Formatter.converter = gmtime
    logging.basicConfig(level=logging.INFO, format="%(asctime)sZ %(levelname)s %(message)s",
                        datefmt="%Y-%m-%dT%H:%M:%S")
    database_url()  # A missing configuration is not a transient connection failure.
    stop = Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    run(stop)
