import logging
import signal
from threading import Event

import psycopg

from app.db import open_connection
from simulation.tick import tick

INTERVAL = 2
WORKER_LOCK = 161803399


def run_cycle(db):
    for farm in db.execute("SELECT farm_id FROM simulation_state ORDER BY farm_id"):
        try:
            with db.transaction():
                tick(db, farm["farm_id"])
        except psycopg.OperationalError:
            raise
        except psycopg.Error as error:
            logging.warning("Simulation transaction failed for farm %s (%s).",
                            farm["farm_id"], error.sqlstate or type(error).__name__)


def run(stop):
    delay = INTERVAL
    while not stop.is_set():
        try:
            with open_connection(autocommit=True) as db:
                if db.execute("SELECT pg_try_advisory_lock(%s) AS acquired", (WORKER_LOCK,)).fetchone()["acquired"]:
                    while not stop.is_set():
                        run_cycle(db)
                        delay = INTERVAL
                        stop.wait(INTERVAL)
        except psycopg.Error as error:
            logging.warning("Simulation transaction failed (%s). Retrying.", error.sqlstate or type(error).__name__)
            delay = min(delay * 2, 20)
        else:
            delay = INTERVAL
        stop.wait(delay)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    stop = Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    run(stop)
