import argparse
import getpass
import os
import secrets
import warnings
from pathlib import Path

from argon2 import PasswordHasher

OPERATOR_ENV = Path(".env.operator")
DATABASE_ENV = Path(".env.postgres")


def new_secret_file(path: Path):
    # Exclusive creation also protects existing credentials on repeated setup.
    return os.fdopen(
        os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w", encoding="utf-8"
    )


def write_operator(path: Path, username: str, password: str):
    if not 1 <= len(username) <= 100 or any(c in username for c in "\r\n\x00"):
        raise ValueError("Имя оператора должно содержать от 1 до 100 символов и помещаться в одну строку.")
    if not 1 <= len(password) <= 128:
        raise ValueError("Пароль должен содержать от 1 до 128 символов.")
    password_hash = PasswordHasher().hash(password)
    with new_secret_file(path) as target:
        target.write(f"SMARTFARM_OPERATOR_USERNAME={username}\n")
        target.write(f"SMARTFARM_OPERATOR_PASSWORD_HASH={password_hash}\n")
        target.write(f"SMARTFARM_JWT_SECRET={secrets.token_urlsafe(32)}\n")


def write_database_env(path: Path) -> bool:
    """PostgreSQL image and libpq read different names for the same DB password."""
    password = secrets.token_urlsafe(32)
    try:
        with new_secret_file(path) as target:
            target.write(f"POSTGRES_PASSWORD={password}\nPGPASSWORD={password}\n")
    except FileExistsError:
        if not path.is_file():
            raise
        return False
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--username", default="operator")
    parser.add_argument("--output", type=Path, default=OPERATOR_ENV)
    parser.add_argument("--database-only", action="store_true", help="Создать только .env.postgres для Compose.")
    args = parser.parse_args()
    if not args.database_only:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                password = getpass.getpass("Пароль оператора: ")
                if password != getpass.getpass("Повторите пароль: "):
                    parser.error("Пароли различаются.")
            write_operator(args.output, args.username, password)
        except getpass.GetPassWarning:
            parser.error("Для скрытого ввода пароля запустите команду в терминале.")
        except FileExistsError:
            parser.error("Файл уже существует. Укажите другой --output или используйте --database-only.")
        except ValueError as exc:
            parser.error(str(exc))
        print(f"Настройки записаны в {args.output}.")
    if args.database_only or args.output == OPERATOR_ENV:
        if write_database_env(DATABASE_ENV):
            print(f"Настройки базы записаны в {DATABASE_ENV}. Сохраните этот файл вместе с томом БД.")
        else:
            print(f"Файл {DATABASE_ENV} уже существует, оставлен без изменений.")


if __name__ == "__main__":
    main()
