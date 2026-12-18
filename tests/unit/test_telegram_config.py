import io
import json
import urllib.error

import pytest

from app.telegram.bot import TelegramAPI, TelegramAPIError, TelegramSettings, _parse_command


def test_settings_require_numeric_allowlist_and_keep_token_out_of_repr(monkeypatch):
    monkeypatch.setenv("SMARTFARM_TELEGRAM_BOT_TOKEN", "12345:private-test-token")
    monkeypatch.setenv("SMARTFARM_TELEGRAM_ALLOWED_CHAT_IDS", "123, 456, 123")
    settings = TelegramSettings.from_env()

    assert settings.allowed_chat_ids == frozenset({123, 456})
    assert "private-test-token" not in repr(settings)

    monkeypatch.setenv("SMARTFARM_TELEGRAM_ALLOWED_CHAT_IDS", "123,not-a-chat")
    with pytest.raises(RuntimeError, match="положительные ID"):
        TelegramSettings.from_env()

    monkeypatch.delenv("SMARTFARM_TELEGRAM_ALLOWED_CHAT_IDS")
    assert TelegramSettings.from_env().allowed_chat_ids == frozenset()


@pytest.mark.parametrize("value", ["0", "+123", "-123", "9223372036854775808"])
def test_settings_reject_chat_ids_outside_supported_range(monkeypatch, value):
    monkeypatch.setenv("SMARTFARM_TELEGRAM_BOT_TOKEN", "12345:private-test-token")
    monkeypatch.setenv("SMARTFARM_TELEGRAM_ALLOWED_CHAT_IDS", value)
    with pytest.raises(RuntimeError):
        TelegramSettings.from_env()


def test_command_parser_accepts_only_bot_mention():
    assert _parse_command("/briefing@SmartFarmBot 42") == ("briefing", "SmartFarmBot", "42")
    assert _parse_command("/briefing 42 extra") == ("briefing", None, "42 extra")
    assert _parse_command("сделай сводку") is None


def test_bot_api_uses_long_poll_payload_and_does_not_expose_token_on_errors():
    calls = []

    class Response:
        def __init__(self, value):
            self.value = value

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def read(self, _limit):
            return json.dumps(self.value).encode()

    def opener(request, timeout):
        calls.append((request, timeout))
        return Response({"ok": True, "result": []})

    api = TelegramAPI("12345:private-test-token", opener=opener)
    assert api.get_updates(1234, timeout=30) == []
    request, timeout = calls[0]
    assert request.full_url.endswith("/getUpdates")
    assert json.loads(request.data) == {
        "timeout": 30,
        "limit": 100,
        "allowed_updates": ["message"],
        "offset": 1234,
    }
    assert timeout == 45

    def failing_opener(request, timeout):
        raise urllib.error.HTTPError(
            request.full_url, 403, "failure", {},
            io.BytesIO(b'{"ok": false, "error_code": 403, "description": "upstream failed"}'),
        )

    with pytest.raises(TelegramAPIError) as error:
        TelegramAPI("12345:private-test-token", opener=failing_opener).get_me()
    assert "private-test-token" not in str(error.value)
    assert "api.telegram.org" not in str(error.value)
    assert error.value.error_code == 403
