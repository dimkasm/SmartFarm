import argparse
import getpass
import os
import secrets
from pathlib import Path

from argon2 import PasswordHasher


def write_operator(path: Path, username: str, password: str):
    if not 1 <= len(username) <= 100 or any(c in username for c in "\r\n\x00"):
        raise ValueError("Имя оператора должно содержать от 1 до 100 символов и помещаться в одну строку.")
    if not 1 <= len(password) <= 128:
        raise ValueError("Пароль должен содержать от 1 до 128 символов.")
    password_hash = PasswordHasher().hash(password)
    with os.fdopen(
        os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w", encoding="utf-8"
    ) as target:
        target.write(f"SMARTFARM_OPERATOR_USERNAME={username}\n")
        target.write(f"SMARTFARM_OPERATOR_PASSWORD_HASH={password_hash}\n")
        target.write(f"SMARTFARM_JWT_SECRET={secrets.token_urlsafe(32)}\n")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--username", default="operator")
    parser.add_argument("--output", type=Path, default=Path(".env.operator"))
    args = parser.parse_args()
    password = getpass.getpass("Пароль оператора: ")
    if password != getpass.getpass("Повторите пароль: "):
        parser.error("Пароли различаются.")
    try:
        write_operator(args.output, args.username, password)
    except FileExistsError:
        parser.error("Файл уже существует. Укажите другой --output.")
    except ValueError as exc:
        parser.error(str(exc))
    print(f"Настройки записаны в {args.output}.")


if __name__ == "__main__":
    main()
