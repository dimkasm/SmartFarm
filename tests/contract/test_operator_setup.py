import os
import stat

import pytest

from app.settings import AuthSettings
from scripts.setup_operator import main, write_operator


def test_setup_separates_database_and_operator_secrets(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("sys.argv", ["setup_operator"])
    password = "Пароль с пробелами "
    monkeypatch.setattr("getpass.getpass", lambda _prompt: password)
    main()
    operator = tmp_path / ".env.operator"
    database = tmp_path / ".env.postgres"
    for path in (operator, database):
        if os.name == "posix":
            assert stat.S_IMODE(path.stat().st_mode) == 0o600
        assert password not in path.read_text(encoding="utf-8")
    config = dict(line.split("=", 1) for line in operator.read_text().splitlines())
    for key, value in config.items():
        monkeypatch.setenv(key, value)
    settings = AuthSettings.from_env()
    assert settings.password_hash.startswith("$argon2id$") and len(settings.jwt_key) == 32
    db = dict(line.split("=", 1) for line in database.read_text().splitlines())
    assert set(db) == {"POSTGRES_PASSWORD", "PGPASSWORD"}
    assert db["POSTGRES_PASSWORD"] == db["PGPASSWORD"] != config["SMARTFARM_JWT_SECRET"]

    monkeypatch.setattr("sys.argv", ["setup_operator", "--database-only"])
    monkeypatch.setattr("getpass.getpass", lambda _prompt: pytest.fail("Unexpected operator prompt"))
    main()
    assert db == dict(line.split("=", 1) for line in database.read_text().splitlines())
    with pytest.raises(FileExistsError):
        write_operator(operator, "another", password)
    assert config == dict(line.split("=", 1) for line in operator.read_text().splitlines())
    output = capsys.readouterr().out
    for secret in (password, db["PGPASSWORD"], settings.password_hash, config["SMARTFARM_JWT_SECRET"]):
        assert secret not in output


def test_database_only_upgrades_existing_setup_without_reading_password(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    operator = tmp_path / ".env.operator"
    operator.write_text("unchanged", encoding="utf-8")
    monkeypatch.setattr("sys.argv", ["setup_operator", "--database-only"])
    monkeypatch.setattr("getpass.getpass", lambda _prompt: pytest.fail("Unexpected operator prompt"))
    main()
    assert (tmp_path / ".env.postgres").is_file()
    assert operator.read_text(encoding="utf-8") == "unchanged"


def test_password_prompt_never_falls_back_to_echo(monkeypatch, tmp_path):
    import warnings

    def unsafe_prompt(_prompt):
        import getpass

        warnings.warn("no private terminal", getpass.GetPassWarning)
        return "visible"

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("sys.argv", ["setup_operator"])
    monkeypatch.setattr("getpass.getpass", unsafe_prompt)
    with pytest.raises(SystemExit) as error:
        main()
    assert error.value.code == 2
    assert not list(tmp_path.iterdir())


def test_usernames_cannot_break_the_environment_file(tmp_path):
    target = tmp_path / "operator"
    for username in ("", "user\nOTHER=1", "foo\rbar", "bad\x00name", "a" * 101):
        with pytest.raises(ValueError):
            write_operator(target, username, "test")
    assert not target.exists()
