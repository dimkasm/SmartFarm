from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row

from app.errors import db_unavailable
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


def require_state(db, *, lock=False):
    query = "SELECT * FROM simulation_state FOR UPDATE" if lock else "SELECT 1 FROM simulation_state"
    try:
        state = db.execute(query).fetchone()
    except psycopg.errors.UndefinedTable:
        # The database may be reachable before migrations and seed are complete.
        raise db_unavailable() from None
    if state is None:
        # Without the singleton row SELECT FOR UPDATE holds no lock.
        raise db_unavailable()
    return state


def lock_state(db):
    return require_state(db, lock=True)


def items(rows):
    return {"items": rows}
