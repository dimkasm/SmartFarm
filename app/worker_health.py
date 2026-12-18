"""Compose readiness: the active worker must have reported for this session."""

import psycopg

from app.db import connect
from simulation.worker import WORKER_LOCK, WORKER_READY_NAME


def worker_ready():
    # A heartbeat from the previous process can still be fresh after a restart.
    # A single fresh farm proves the leader is making progress. A new farm has
    # a NULL heartbeat until its first pass, and a blocked farm must not hide
    # the healthy ones. /simulation?farm=... reports individual status.
    # Inspect the single-key advisory lock without acquiring it from this probe.
    with connect() as db:
        return db.execute("""
            SELECT EXISTS (
                SELECT FROM simulation_state s
                JOIN pg_locks l ON l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
                JOIN pg_stat_activity a ON a.pid = l.pid
                WHERE l.locktype = 'advisory' AND l.granted AND l.mode = 'ExclusiveLock'
                  AND l.classid = 0 AND l.objid = %s AND l.objsubid = 1
                  AND a.application_name = %s AND s.heartbeat_at >= a.backend_start
                  AND s.heartbeat_at BETWEEN clock_timestamp() - interval '10 seconds' AND clock_timestamp()
            ) AS ready
            """, (WORKER_LOCK, WORKER_READY_NAME)).fetchone()["ready"]


if __name__ == "__main__":
    try:
        healthy = worker_ready()
    except psycopg.Error:
        healthy = False
    raise SystemExit(0 if healthy else 1)
