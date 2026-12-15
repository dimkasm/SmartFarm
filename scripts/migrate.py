from pathlib import Path
from time import sleep

import psycopg

from app.db import connect

ROOT = Path(__file__).resolve().parents[1]
SETUP_LOCK = 161803398


def wait_for_database():
    # compose restart can bypass the initial depends_on readiness ordering.
    # Retry only the connection probe, never a migration or a seed statement.
    for delay in (1, 2, 3, 4, 5, None):
        try:
            with connect() as db:
                db.execute("SELECT 1")
            return
        except psycopg.OperationalError:
            if delay is None:
                raise RuntimeError("База данных недоступна при запуске.") from None
            sleep(delay)


def migrate():
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(%s)", (SETUP_LOCK,))
        db.execute("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)")
        applied = {row["name"] for row in db.execute("SELECT name FROM schema_migrations")}
        for source in sorted((ROOT / "sql/migrations").glob("*.sql")):
            if source.name not in applied:
                db.execute(source.read_text(encoding="utf-8"))
                db.execute("INSERT INTO schema_migrations (name) VALUES (%s)", (source.name,))


if __name__ == "__main__":
    wait_for_database()
    migrate()
