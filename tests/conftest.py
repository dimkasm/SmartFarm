import os

import secrets

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from app.main import create_app
from scripts.migrate import migrate
from scripts.seed import seed
from scripts.setup_operator import write_operator


@pytest.fixture
def operator(tmp_path, monkeypatch):
    password = secrets.token_urlsafe(24) + " "
    config = tmp_path / "operator"
    write_operator(config, "operator", password)
    for line in config.read_text().splitlines():
        key, value = line.split("=", 1)
        monkeypatch.setenv(key, value)
    return {"username": "operator", "password": password}


@pytest.fixture
def database(monkeypatch):
    admin = os.environ.get("TEST_DATABASE_URL")
    if not admin:
        pytest.skip("Set TEST_DATABASE_URL to an isolated PostgreSQL server.")
    if not conninfo_to_dict(admin).get("dbname", "").endswith("_test"):
        pytest.fail("TEST_DATABASE_URL must point to a database ending in _test.")
    name = "smartfarm_test_" + secrets.token_hex(8)
    with psycopg.connect(admin, autocommit=True) as db:
        db.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
        try:
            monkeypatch.setenv("DATABASE_URL", make_conninfo(admin, dbname=name))
            migrate()
            seed()
            yield
        finally:
            db.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))


@pytest.fixture
def api(database, operator):
    with TestClient(create_app()) as client:
        response = client.post("/api/v1/auth/login", json=operator)
        assert response.status_code == 200
        client.headers["Authorization"] = "Bearer " + response.json()["access_token"]
        yield client
