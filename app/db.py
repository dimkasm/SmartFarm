from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row

from app.errors import missing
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
    row = db.execute("""
        SELECT * FROM simulation_state
        WHERE (%s::bigint IS NULL OR farm_id = %s) ORDER BY farm_id LIMIT 1 FOR UPDATE
        """, (farm_id, farm_id)).fetchone()
    if row is None:
        raise missing()
    return row


def items(rows):
    return {"items": rows}
