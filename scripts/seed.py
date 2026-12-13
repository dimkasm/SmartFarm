from app.db import connect
from scripts.migrate import ROOT, SETUP_LOCK


def seed():
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(%s)", (SETUP_LOCK,))
        db.execute((ROOT / "sql/seed.sql").read_text(encoding="utf-8"))


if __name__ == "__main__":
    seed()
