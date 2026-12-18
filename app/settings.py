import base64
import os
import re
from dataclasses import dataclass, field

from argon2 import PasswordHasher, Type, extract_parameters
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError


@dataclass(frozen=True)
class AuthSettings:
    username: str
    password_hash: str = field(repr=False)
    jwt_key: bytes = field(repr=False)

    @classmethod
    def from_env(cls):
        username = os.environ.get("SMARTFARM_OPERATOR_USERNAME", "")
        password_hash = os.environ.get("SMARTFARM_OPERATOR_PASSWORD_HASH", "")
        encoded_key = os.environ.get("SMARTFARM_JWT_SECRET", "")
        if not 1 <= len(username) <= 100 or any(c in username for c in "\r\n\x00"):
            raise RuntimeError("Укажите SMARTFARM_OPERATOR_USERNAME.")
        try:
            parameters = extract_parameters(password_hash)
        except (InvalidHashError, ValueError):
            raise RuntimeError("Укажите корректный Argon2id-хеш оператора.") from None
        if parameters.type != Type.ID or not re.fullmatch(
            r"\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+", password_hash
        ):
            raise RuntimeError("Укажите корректный Argon2id-хеш оператора.")
        try:
            PasswordHasher().verify(password_hash, "smartfarm-configuration-check")
        except VerifyMismatchError:
            pass
        except (InvalidHashError, VerificationError):
            raise RuntimeError("Укажите корректный Argon2id-хеш оператора.") from None
        if not re.fullmatch(r"[A-Za-z0-9_-]{43}=?", encoded_key):
            raise RuntimeError("Укажите SMARTFARM_JWT_SECRET из 32 случайных байтов в Base64URL.")
        jwt_key = base64.urlsafe_b64decode(encoded_key.rstrip("=") + "=")
        if base64.urlsafe_b64encode(jwt_key).decode().rstrip("=") != encoded_key.rstrip("="):
            raise RuntimeError("Укажите канонический ключ Base64URL.")
        return cls(username, password_hash, jwt_key)


def database_url():
    value = os.environ.get("DATABASE_URL")
    if not value:
        raise RuntimeError("Укажите DATABASE_URL.")
    return value


def briefing_reading_max_age_minutes() -> int:
    value = os.environ.get("SMARTFARM_BRIEFING_READING_MAX_AGE_MINUTES", "10")
    if not re.fullmatch(r"[1-9][0-9]{0,3}", value) or int(value) > 1440:
        raise RuntimeError("Укажите возраст показания для сводки от 1 до 1440 минут.")
    return int(value)


def telegram_bot_username() -> str | None:
    username = os.environ.get("SMARTFARM_TELEGRAM_BOT_USERNAME", "").strip()
    return username if re.fullmatch(r"[a-zA-Z0-9_]{3,29}[bB][oO][tT]", username) else None


if __name__ == "__main__":
    AuthSettings.from_env()
    database_url()
