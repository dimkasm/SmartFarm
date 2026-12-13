from pathlib import Path

from app.db import connect

ROOT = Path(__file__).resolve().parents[1]
SETUP_LOCK = 161803398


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
    migrate()
