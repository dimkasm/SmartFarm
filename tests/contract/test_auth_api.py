import logging
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from time import time

import jwt
import pytest
from fastapi.testclient import TestClient

from app.db import connect
from app.main import create_app
from app.settings import AuthSettings

LOGIN = "/api/v1/auth/login"
DASHBOARD = "/api/v1/dashboard"
COMMAND = "/api/v1/plantings"


def test_invalid_settings_fail_startup(operator, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "unused")
    for key, value, message in (
        ("SMARTFARM_JWT_SECRET", "invalid", "SMARTFARM_JWT_SECRET"),
        ("SMARTFARM_OPERATOR_USERNAME", "bad\nname", "SMARTFARM_OPERATOR_USERNAME"),
        ("SMARTFARM_OPERATOR_PASSWORD_HASH", "invalid", "Argon2id"),
        ("DATABASE_URL", "", "DATABASE_URL"),
    ):
        with monkeypatch.context() as env, pytest.raises(RuntimeError, match=message):
            env.setenv(key, value)
            with TestClient(create_app()):
                pytest.fail(f"Startup accepted an invalid {key}.")


def test_login_validation_rejection_and_throttle(operator, monkeypatch, caplog):
    monkeypatch.setenv("DATABASE_URL", "unused")
    now = 0
    monkeypatch.setattr("app.auth.monotonic", lambda: now)
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    with TestClient(create_app()) as client:
        for bad in ({"username": ""}, {"username": "x" * 101}, {"password": 1}, {"password": "x" * 129}, {"extra": 0}):
            invalid = client.post(LOGIN, json={**operator, **bad})
            assert invalid.status_code == 422 and invalid.json()["error"]["code"] == "VALIDATION_ERROR"
            assert invalid.headers["Cache-Control"] == "no-store"
            assert operator["password"] not in invalid.text
        wrong = client.post(LOGIN, json={**operator, "password": operator["password"].rstrip()})
        assert wrong.status_code == 401
        assert wrong.json()["error"]["code"] == "INVALID_CREDENTIALS"

        login = client.post(LOGIN, json=operator)
        assert login.status_code == 200
        assert login.headers["Cache-Control"] == "no-store"
        body = login.json()
        assert body["token_type"] == "bearer" and body["expires_in"] == 900
        assert int(time()) - 10 <= jwt.decode(
            body["access_token"], AuthSettings.from_env().jwt_key,
            algorithms=["HS256"], audience="smartfarm-api", issuer="smartfarm",
        )["iat"] <= int(time())

        with ThreadPoolExecutor(max_workers=5) as executor:
            attempts = list(executor.map(
                lambda i: client.post(LOGIN, json={**operator, "username": f"other-{i}"}),
                range(5),
            ))
        assert [response.status_code for response in attempts].count(401) == 3
        assert [response.status_code for response in attempts].count(429) == 2
        for response in attempts:
            if response.status_code == 401:
                assert response.json() == wrong.json()
            else:
                assert response.headers["Retry-After"] == "60"
        now = 59.5
        assert client.post(LOGIN, json=operator).headers["Retry-After"] == "1"
        now = 60
        assert client.post(LOGIN, json=operator).status_code == 200

        for status in (200, 401, 422, 429):
            assert f"operator_login status={status}" in caplog.text
        for secret in (operator["password"].strip(), os.environ["SMARTFARM_OPERATOR_PASSWORD_HASH"],
                       os.environ["SMARTFARM_JWT_SECRET"], body["access_token"]):
            assert secret not in caplog.text


def test_rejected_tokens_stop_before_database(operator, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "unused")
    key = AuthSettings.from_env().jwt_key
    now = int(time())
    claims = {"iss": "smartfarm", "aud": "smartfarm-api", "sub": "operator", "iat": now, "exp": now + 900}

    def sign(payload, secret=key, algorithm="HS256", kind="at+jwt"):
        return jwt.encode(payload, secret, algorithm=algorithm, headers={"typ": kind})

    invalid = [
        None, "malformed", sign(claims, secret=b"s" * 32), sign(claims, algorithm="HS384", secret=b"s" * 48),
        sign(claims, kind="JWT"), sign({**claims, "iss": "other"}), sign({**claims, "aud": "other"}),
        sign({**claims, "sub": "other"}), sign({**claims, "aud": ["smartfarm-api"]}),
        sign({**claims, "iat": str(now)}), sign({**claims, "exp": float(now + 900)}),
        sign({**claims, "exp": now + 901}), sign({**claims, "iat": now + 300, "exp": now + 1200}),
        *(sign({k: v for k, v in claims.items() if k != absent}) for absent in claims),
        sign({**claims, "iat": now - 901, "exp": now - 1}),
    ]
    with TestClient(create_app()) as client:
        for token in invalid:
            headers = {"Authorization": f"Bearer {token}"} if token else {}
            for response in (client.get(DASHBOARD, headers=headers), client.post(COMMAND, headers=headers, json={})):
                assert response.status_code == 401
                assert response.headers["WWW-Authenticate"] == "Bearer"
                assert response.json()["error"]["code"] == "UNAUTHORIZED"

        malformed = client.post(COMMAND, content="{", headers={"Content-Type": "application/json"})
        assert malformed.status_code == 401

        duplicate = [("Authorization", f"Bearer {sign(claims)}"), ("Authorization", "Bearer invalid")]
        assert client.get(DASHBOARD, headers=duplicate).status_code == 401


def test_all_business_routes_require_bearer_before_body_or_db(operator, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "unused")
    monkeypatch.setattr("app.db.open_connection", lambda: pytest.fail("Unauthorized database access"))
    with TestClient(create_app()) as client:
        paths = client.get("/openapi.json").json()["paths"]
        assert {LOGIN, DASHBOARD, COMMAND, "/api/v1/health"} <= paths.keys()
        for path, methods in paths.items():
            for method, operation in methods.items():
                if (method, path) in {("post", LOGIN), ("get", "/api/v1/health")}:
                    assert not operation.get("security")
                    continue
                assert operation["security"] == [{"HTTPBearer": []}]
                assert "401" in operation["responses"]
                response = client.request(method, path.replace("{id}", "1"), content="{",
                                          headers={"Content-Type": "application/json"})
                assert response.status_code == 401, (method, path)
                assert response.headers["WWW-Authenticate"] == "Bearer"
                assert response.headers["Cache-Control"] == "no-store"


def test_jwt_expires_at_900_real_seconds_before_step(api, monkeypatch):
    token = api.headers["Authorization"].split()[1]
    claims = jwt.decode(token, AuthSettings.from_env().jwt_key, algorithms=["HS256"], audience="smartfarm-api")
    assert claims["exp"] - claims["iat"] == 900

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(timestamp, tz)

    timestamp = claims["exp"] - 1
    monkeypatch.setattr("jwt.api_jwt.datetime", Clock)
    assert api.get(DASHBOARD).status_code == 200
    timestamp = claims["exp"]
    assert api.post("/api/v1/simulation/step", json={}).status_code == 401
    with connect() as db:
        state = db.execute("SELECT pending_step, tick_no FROM simulation_state").fetchone()
        assert state == {"pending_step": False, "tick_no": 0}
