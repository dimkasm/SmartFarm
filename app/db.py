from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row

from app.errors import db_unavailable, missing
from app.settings import database_url


def open_connection(*, autocommit=False):
    return psycopg.connect(database_url(), row_factory=dict_row, connect_timeout=3,
                           options="-c timezone=UTC -c statement_timeout=15000", autocommit=autocommit)


@contextmanager
def connect(*, snapshot=False):
    with open_connection() as db:
        if snapshot:
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        yield db


def resolve_farm(db, farm_id):
    row = db.execute("""
        SELECT id FROM farms WHERE (%s::bigint IS NULL OR id = %s) ORDER BY id LIMIT 1
        """, (farm_id, farm_id)).fetchone()
    if row is None:
        raise missing()
    return row["id"]


def lock_state(db, farm_id=None):
    # The default is the first *farm*, not the first healthy state. Never
    # silently apply commands to a different farm if a clock is missing.
    row = db.execute("""
        SELECT * FROM simulation_state
        WHERE farm_id = coalesce(%s::bigint, (SELECT min(id) FROM farms)) FOR UPDATE
        """, (farm_id,)).fetchone()
    if row is None:
        resolve_farm(db, farm_id)  # Distinguish an unknown id (404) from a missing clock (503).
        raise db_unavailable()
    return row


def items(rows):
    return {"items": rows}
