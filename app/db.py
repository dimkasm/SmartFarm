from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row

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


def lock_state(db):
    return db.execute("SELECT * FROM simulation_state FOR UPDATE").fetchone()


def items(rows):
    return {"items": rows}
