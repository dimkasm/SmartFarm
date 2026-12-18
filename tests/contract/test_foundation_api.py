from fastapi.testclient import TestClient

from app.db import connect
from app.main import create_app

HEALTH = "/api/v1/health"


def test_readiness_and_lock_need_seeded_database(api):
    assert api.get(HEALTH, headers={"Authorization": "invalid"}).json() == {"status": "ok", "db": True}
    with connect() as db:
        old_name = db.execute("SELECT name FROM zones WHERE id = 1").fetchone()
        db.execute("DELETE FROM simulation_state")

    for result in (api.get(HEALTH), api.patch("/api/v1/zones/1", json={"name": "Без блокировки"})):
        assert result.status_code == 503
        assert result.json()["error"]["code"] == "DB_UNAVAILABLE"
    with connect() as db:
        assert db.execute("SELECT name FROM zones WHERE id = 1").fetchone() == old_name
        db.execute("ALTER TABLE simulation_state RENAME TO state_not_ready")
    assert api.get(HEALTH).status_code == 503


def test_database_loss_and_unexpected_failure_do_not_leak_details(operator, tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("DATABASE_URL", f"host={tmp_path} dbname=not_running")
    with TestClient(create_app()) as client:
        failed = client.get(HEALTH)
        assert failed.status_code == 503 and failed.json()["error"]["code"] == "DB_UNAVAILABLE"
        assert str(tmp_path) not in failed.text

        def fail():
            raise RuntimeError(operator["password"])

        monkeypatch.setattr("app.db.open_connection", fail)
        unexpected = client.get(HEALTH)
        error = unexpected.json()["error"]
        assert unexpected.status_code == 500 and error["code"] == "INTERNAL_ERROR"
        assert error["message"] and error["details"] == {}
        assert operator["password"].strip() not in unexpected.text + caplog.text


def test_spa_routes_do_not_shadow_swagger_or_api(operator, tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "unused")
    monkeypatch.setattr("app.main.DIST", tmp_path)
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets/entry.js").write_text("/* entry */")
    (tmp_path / "index.html").write_text("<main>SmartFarm</main>")
    with TestClient(create_app()) as client:
        for path in ("/", "/login", "/farm", "/farms", "/farms/1", "/greenhouses/2", "/zones/1",
                     "/resources", "/alerts", "/reports", "/profile", "/appearance"):
            page = client.get(path)
            assert page.status_code == 200 and page.text == "<main>SmartFarm</main>"
            assert page.headers["Cache-Control"] == "no-cache"
        assert client.get("/assets/entry.js").text == "/* entry */"
        assert "Swagger UI" in client.get("/docs").text
        assert client.get("/api/v1").json()["error"]["code"] == "NOT_FOUND"
        assert client.get("/api/v1/farm").status_code == 401
        assert client.get("/zones/invalid").status_code == 404


def test_unknown_api_paths_and_methods_do_not_require_login(operator, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "unused")
    with TestClient(create_app()) as client:
        token = client.post("/api/v1/auth/login", json=operator).json()["access_token"]
        for headers in ({}, {"Authorization": "Bearer invalid"}, {"Authorization": f"Bearer {token}"}):
            for path in ("/api/v1/not-found", "/api/v1/unknown", "/api/v1/dashboard/"):
                response = client.get(path, headers=headers, follow_redirects=False)
                assert response.status_code == 404 and response.json()["error"]["code"] == "NOT_FOUND"
            wrong_method = client.post("/api/v1/dashboard", headers=headers)
            assert wrong_method.status_code == 405 and "GET" in wrong_method.headers["Allow"]
        # A registered route still requires credentials before path or body validation.
        assert client.patch("/api/v1/zones/not-an-id", content="{").status_code == 401
