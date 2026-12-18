from collections import deque
from datetime import datetime, timezone
from math import ceil
from secrets import compare_digest, token_urlsafe
from threading import Lock
from time import monotonic

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import Request, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.errors import ApiError

TOKEN_TTL = 900
ISSUER = "smartfarm"
AUDIENCE = "smartfarm-api"
SUBJECT = "operator"
TOKEN_TYPE = "at+jwt"
bearer = HTTPBearer(auto_error=False, bearerFormat="JWT")


class OperatorAuth:
    def __init__(self, settings):
        self.settings = settings
        self.hasher = PasswordHasher()
        self.attempts = deque()
        self.lock = Lock()

    def login(self, username, password):
        with self.lock:
            now = monotonic()
            while self.attempts and now - self.attempts[0] >= 60:
                self.attempts.popleft()
            if len(self.attempts) >= 5:
                retry_after = ceil(60 - (now - self.attempts[0]))
                raise ApiError(429, "TOO_MANY_ATTEMPTS", "Слишком много попыток входа.",
                               {"Retry-After": str(retry_after)})
            self.attempts.append(now)

        try:
            password_ok = self.hasher.verify(self.settings.password_hash, password)
        except VerifyMismatchError:
            password_ok = False
        username_ok = compare_digest(username.encode(), self.settings.username.encode())
        if not (username_ok and password_ok):
            raise ApiError(401, "INVALID_CREDENTIALS", "Неверное имя пользователя или пароль.")
        issued = int(datetime.now(timezone.utc).timestamp())
        return jwt.encode(
            {"iss": ISSUER, "aud": AUDIENCE, "sub": SUBJECT, "iat": issued, "exp": issued + TOKEN_TTL,
             "jti": token_urlsafe(16)},
            self.settings.jwt_key, algorithm="HS256", headers={"typ": TOKEN_TYPE},
        )

    def accepts(self, token):
        if len(token) > 2048:
            return False
        try:
            decoded = jwt.decode_complete(
                token, self.settings.jwt_key, algorithms=["HS256"], issuer=ISSUER, audience=AUDIENCE,
                subject=SUBJECT, options={"require": ["iss", "aud", "sub", "iat", "exp"], "strict_aud": True},
            )
        except (jwt.InvalidTokenError, TypeError, ValueError, OverflowError):
            return False
        claims = decoded["payload"]
        return (
            decoded["header"].get("typ") == TOKEN_TYPE
            and type(claims["iat"]) is int and type(claims["exp"]) is int
            and claims["exp"] - claims["iat"] == TOKEN_TTL
        )


def require_operator(request: Request, credentials: HTTPAuthorizationCredentials | None = Security(bearer)):
    if getattr(request.state, "operator_authenticated", False):
        return
    if (credentials is None or len(request.headers.getlist("authorization")) != 1
            or not request.app.state.auth.accepts(credentials.credentials)):
        raise ApiError(401, "UNAUTHORIZED", "Войдите, чтобы продолжить.", {"WWW-Authenticate": "Bearer"})
    request.state.operator_authenticated = True
