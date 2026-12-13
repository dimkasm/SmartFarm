from concurrent.futures import ThreadPoolExecutor
from time import time

import jwt
import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.settings import AuthSettings

LOGIN = "/api/v1/auth/login"
DASHBOARD = "/api/v1/dashboard"
COMMAND = "/api/v1/plantings"


def test_invalid_settings_fail_startup(operator, monkeypatch):
    monkeypatch.setenv("SMARTFARM_JWT_SECRET", "invalid")
    with pytest.raises(RuntimeError, match="SMARTFARM_JWT_SECRET"):
        with TestClient(create_app()):
            pytest.fail("Startup accepted an invalid secret.")


def test_login_validation_rejection_and_throttle(operator, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "unused")
    with TestClient(create_app()) as client:
        invalid = client.post(LOGIN, json={**operator, "username": ""})
        assert invalid.status_code == 422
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
                assert 1 <= int(response.headers["Retry-After"]) <= 60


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
        sign({**claims, "sub": "other"}), sign({k: v for k, v in claims.items() if k != "exp"}),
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
