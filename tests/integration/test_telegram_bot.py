from datetime import UTC, datetime
from urllib.parse import parse_qs, urlparse

import pytest

from app.db import connect
from app.telegram.bot import TelegramAPIError, TelegramBot, TelegramSettings


class FakeTelegramAPI:
    def __init__(self):
        self.messages = []
        self.fail_send = False
        self.permanent_fail_chat_ids = set()
        self.poll_calls = []

    def send_message(self, chat_id, text):
        if chat_id in self.permanent_fail_chat_ids:
            raise TelegramAPIError("sendMessage", error_code=403)
        if self.fail_send:
            raise TelegramAPIError("sendMessage", retry_after=1)
        self.messages.append((chat_id, text))
        return {"message_id": len(self.messages)}

    def get_updates(self, offset, *, timeout):
        self.poll_calls.append((offset, timeout))
        return []


def update(update_id, chat_id, text, *, chat_type="private", sender_id=None):
    return {
        "update_id": update_id,
        "message": {
            "chat": {"id": chat_id, "type": chat_type},
            "from": {"id": chat_id if sender_id is None else sender_id},
            "text": text,
        },
    }


def make_farm(name, *, active=True):
    with connect() as db:
        farm_id = db.execute("INSERT INTO farms (name) VALUES (%s) RETURNING id", (name,)).fetchone()["id"]
        if active:
            db.execute("""
                INSERT INTO simulation_state (farm_id, simulated_at, seed)
                VALUES (%s, %s, 991)
                """, (farm_id, datetime.now(UTC)))
    return farm_id


def add_critical_alert(farm_id):
    with connect() as db:
        return db.execute("""
            INSERT INTO alerts (farm_id, zone_id, code, severity, opened_at)
            VALUES (%s, NULL, 'WATER_EMPTY', 'CRITICAL', %s)
            RETURNING id
            """, (farm_id, datetime.now(UTC))).fetchone()["id"]


def bot_for(chat_id):
    fake = FakeTelegramAPI()
    bot = TelegramBot(TelegramSettings("test-token", frozenset({chat_id})), api=fake)
    bot.bot_username = "smartfarmbot"
    return bot, fake


def test_feature_switch_pauses_bot_commands_and_resumes_existing_subscriptions(api, monkeypatch):
    features = "/api/v1/profile/features"
    profile = "/api/v1/profile/telegram"
    monkeypatch.setenv("SMARTFARM_TELEGRAM_BOT_USERNAME", "SmartFarmBot")
    chat_id = 70031
    bot, fake = bot_for(chat_id)
    farm_id = make_farm("Telegram with pause")
    assert api.get(features, headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert api.get(features).json() == {"assistant_avatar": False, "ai_reports": True, "telegram_bot": True}
    assert api.patch(features, json={"feature": "assistant_avatar", "enabled": "true"}).status_code == 422
    assert api.patch(features, json={"feature": "assistant_avatar", "enabled": True}).json()["assistant_avatar"]
    assert api.post(profile + "/link").status_code == 200
    bot.handle_update(update(1, chat_id, f"/subscribe {farm_id}"))
    assert len(fake.messages) == 1

    assert api.patch(features, json={"changes": {"telegram_bot": False, "ai_reports": "false"}}).status_code == 422
    assert api.get(features).json() == {"assistant_avatar": True, "ai_reports": True, "telegram_bot": True}
    saved = api.patch(features, json={"changes": {"telegram_bot": False, "ai_reports": False}})
    assert saved.status_code == 200
    assert api.get(features).json() == {"assistant_avatar": True, "ai_reports": False, "telegram_bot": False}
    assert api.get(profile).json()["pending"] is None
    assert api.post(profile + "/link").status_code == 409
    bot.handle_update(update(2, chat_id, "/farms"))
    old_event = add_critical_alert(farm_id)
    bot.deliver_pending_notifications()
    assert len(fake.messages) == 1
    with connect() as db:
        db.execute("UPDATE alerts SET status = 'RESOLVED', resolved_at = clock_timestamp() WHERE id = %s", (old_event,))

    assert api.patch(features, json={"feature": "telegram_bot", "enabled": True}).json()["telegram_bot"]
    new_event = add_critical_alert(farm_id)
    bot.deliver_pending_notifications()
    assert len(fake.messages) == 2 and "Критическое событие" in fake.messages[-1][1]
    with connect(snapshot=True) as db:
        rows = db.execute("SELECT alert_id FROM telegram_alert_deliveries WHERE alert_id IN (%s, %s)", (old_event, new_event)).fetchall()
    assert rows == [{"alert_id": new_event}]
    bot.handle_update(update(3, chat_id, "/subscriptions"))
    assert "Telegram with pause" in fake.messages[-1][1]


def test_profile_link_requires_the_requesting_session_and_enables_bot_commands(api, operator, monkeypatch):
    profile = "/api/v1/profile/telegram"
    monkeypatch.setenv("SMARTFARM_TELEGRAM_BOT_USERNAME", "SmartFarmBot")
    user_id = 70011
    impostor_id = 70012
    fake = FakeTelegramAPI()
    bot = TelegramBot(TelegramSettings("test-token", frozenset()), api=fake)
    bot.bot_username = "smartfarmbot"
    farm_id = make_farm("Telegram profile farm")

    assert api.get(profile, headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert api.get(profile).json() == {"bot_username": "SmartFarmBot", "account": None, "pending": None}
    url = api.post(profile + "/link").json()["url"]
    code = parse_qs(urlparse(url).query)["start"][0]
    request_id = api.get(profile).json()["pending"]["request_id"]
    body = {"request_id": request_id}
    assert api.post(profile + "/confirm", json=body).status_code == 409

    bot.handle_update(update(1, impostor_id, f"/start {code}", chat_type="group"))
    assert api.get(profile).json()["pending"]["account"] is None
    message = update(2, user_id, f"/start {code}")
    message["message"]["from"]["username"] = "farm_operator"
    bot.handle_update(message)
    bot.handle_update(update(3, impostor_id, f"/start {code}"))
    bot.handle_update(update(4, user_id, "/farms"))
    assert not any("Telegram profile farm" in message for _, message in fake.messages)
    account = {"chat_id": str(user_id), "telegram_username": "farm_operator"}
    assert api.get(profile).json()["pending"]["account"] == account

    other_token = api.post("/api/v1/auth/login", json=operator).json()["access_token"]
    other_headers = {"Authorization": f"Bearer {other_token}"}
    assert api.get(profile, headers=other_headers).json()["pending"] is None
    assert api.post(profile + "/confirm", headers=other_headers, json=body).status_code == 409
    assert api.post(profile + "/confirm", json=body).json() == account
    assert api.post(profile + "/confirm", json=body).status_code == 409
    assert api.post(profile + "/link").status_code == 409
    bot.handle_update(update(5, user_id, f"/subscribe {farm_id}"))
    add_critical_alert(farm_id)
    bot.deliver_pending_notifications()
    assert "Критическое событие" in fake.messages[-1][1]

    assert api.delete(profile).status_code == 204
    assert api.get(profile).json()["account"] is None
    bot.settings = TelegramSettings("test-token", frozenset({user_id}))
    delivered = len(fake.messages)
    bot.handle_update(update(6, user_id, "/farms"))
    with connect(snapshot=True) as db:
        assert db.execute("SELECT count(*) AS total FROM telegram_farm_subscriptions").fetchone()["total"] == 0
    bot.deliver_pending_notifications()
    assert len(fake.messages) == delivered


def test_expired_and_replaced_profile_links_cannot_be_claimed(api, monkeypatch):
    path = "/api/v1/profile/telegram"
    monkeypatch.setenv("SMARTFARM_TELEGRAM_BOT_USERNAME", "SmartFarmBot")
    chat_id = 70021
    bot, _ = bot_for(chat_id)
    previous = api.post(path + "/link").json()["url"]
    current = api.post(path + "/link").json()["url"]
    current_id = api.get(path).json()["pending"]["request_id"]
    old_code = parse_qs(urlparse(previous).query)["start"][0]
    bot.handle_update(update(1, chat_id, f"/start {old_code}"))
    assert api.get(path).json()["pending"]["account"] is None
    with connect() as db:
        db.execute("UPDATE telegram_profile_requests SET expires_at = clock_timestamp() - interval '1 second'")
    new_code = parse_qs(urlparse(current).query)["start"][0]
    bot.handle_update(update(2, chat_id, f"/start {new_code}"))
    assert api.get(path).json()["pending"] is None
    assert api.post(path + "/confirm", json={"request_id": current_id}).status_code == 409


def test_allowlist_archives_and_replayed_updates_are_rejected(database):
    allowed_chat = 70001
    unauthorized_chat = 70002
    farm_id = make_farm("Telegram active farm")
    archived_id = make_farm("Telegram archived farm", active=False)
    bot, fake = bot_for(allowed_chat)

    bot.handle_update(update(25, allowed_chat, f"/use {farm_id}", chat_type="group"))
    bot.handle_update(update(26, allowed_chat, f"/use {farm_id}", sender_id=99999))
    bot.handle_update(update(27, unauthorized_chat, f"/use {farm_id}"))
    bot.handle_update(update(28, allowed_chat, f"/use {archived_id}"))
    bot.handle_update(update(29, allowed_chat, f"/briefing {archived_id}"))
    bot.handle_update(update(30, allowed_chat, f"/subscribe {archived_id}"))
    bot.handle_update(update(24, allowed_chat, f"/use {farm_id}"))

    assert len(fake.messages) == 3
    assert all("недоступна или архивирована" in text for _, text in fake.messages)
    with connect(snapshot=True) as db:
        assert db.execute("SELECT 1 FROM telegram_chat_preferences WHERE chat_id = %s", (allowed_chat,)).fetchone() is None
        assert db.execute("SELECT next_update_id FROM telegram_bot_state WHERE singleton = true").fetchone()["next_update_id"] == 31
        assert db.execute("SELECT 1 FROM telegram_chat_preferences WHERE chat_id = %s", (unauthorized_chat,)).fetchone() is None


def test_commands_generate_scoped_briefing_and_subscription_updates(database):
    chat_id = 70101
    farm_one = make_farm("Telegram farm one")
    farm_two = make_farm("Telegram farm two")
    archived_id = make_farm("Telegram farm archive", active=False)
    bot, fake = bot_for(chat_id)

    bot.handle_update(update(1, chat_id, "/farms"))
    assert "Telegram farm one" in fake.messages[-1][1]
    assert "Telegram farm two" in fake.messages[-1][1]
    assert "Telegram farm archive" not in fake.messages[-1][1]

    bot.handle_update(update(2, chat_id, f"/use {farm_one}"))
    bot.handle_update(update(3, chat_id, "/briefing"))
    assert f"ID {farm_one}" in fake.messages[-1][1]
    assert "Telegram farm two" not in fake.messages[-1][1]
    assert "Событий по правилам сводки нет." in fake.messages[-1][1]

    old_alert = add_critical_alert(farm_one)
    bot.handle_update(update(4, chat_id, f"/subscribe {farm_one}"))
    bot.handle_update(update(5, chat_id, f"/subscribe {farm_two}"))
    assert "Подписка включена" in fake.messages[-1][1]
    assert old_alert is not None
    with connect() as db:
        db.execute("""
            UPDATE alerts SET status = 'RESOLVED', resolved_at = clock_timestamp()
            WHERE id = %s
            """, (old_alert,))
    new_alert = add_critical_alert(farm_one)
    other_farm_alert = add_critical_alert(farm_two)

    bot.deliver_pending_notifications()
    notifications = [text for _, text in fake.messages if text.startswith("Критическое событие")]
    assert len(notifications) == 2
    assert f"ID {farm_one}" in notifications[0]
    assert f"/briefing {farm_one}" in notifications[0]
    assert f"ID {farm_two}" in notifications[1]
    assert new_alert != other_farm_alert

    # A new process sees the durable delivery ledger and does not send either event again.
    restarted, restarted_api = bot_for(chat_id)
    restarted.deliver_pending_notifications()
    assert restarted_api.messages == []

    bot.handle_update(update(6, chat_id, f"/unsubscribe {farm_one}"))
    assert "отменена" in fake.messages[-1][1]
    with connect(snapshot=True) as db:
        assert db.execute("""
            SELECT farm_id FROM telegram_farm_subscriptions WHERE chat_id = %s ORDER BY farm_id
            """, (chat_id,)).fetchall() == [{"farm_id": farm_two}]


def test_failed_send_is_not_recorded_as_delivered_and_retries(database):
    chat_id = 70201
    farm_id = make_farm("Telegram retry farm")
    bot, fake = bot_for(chat_id)
    bot.handle_update(update(1, chat_id, f"/subscribe {farm_id}"))
    add_critical_alert(farm_id)

    fake.fail_send = True
    with pytest.raises(TelegramAPIError):
        bot.deliver_pending_notifications()
    with connect(snapshot=True) as db:
        assert db.execute("SELECT count(*) AS count FROM telegram_alert_deliveries").fetchone()["count"] == 0

    fake.fail_send = False
    bot.deliver_pending_notifications()
    assert len(fake.messages) == 2  # subscription reply and the alert delivered after retry
    with connect(snapshot=True) as db:
        assert db.execute("SELECT count(*) AS count FROM telegram_alert_deliveries").fetchone()["count"] == 1


def test_permanent_send_failure_does_not_block_other_chats_or_polling(database):
    unavailable_chat = 70301
    available_chat = 70302
    farm_id = make_farm("Telegram permanent failure farm")
    fake = FakeTelegramAPI()
    settings = TelegramSettings("test-token", frozenset({unavailable_chat, available_chat}))
    bot = TelegramBot(settings, api=fake)
    bot.bot_username = "smartfarmbot"
    bot.handle_update(update(1, unavailable_chat, f"/subscribe {farm_id}"))
    bot.handle_update(update(2, available_chat, f"/subscribe {farm_id}"))
    alert_id = add_critical_alert(farm_id)
    fake.permanent_fail_chat_ids.add(unavailable_chat)

    bot.run_once()
    bot.run_once()

    alert_messages = [(chat_id, text) for chat_id, text in fake.messages if text.startswith("Критическое событие")]
    assert len(alert_messages) == 1 and alert_messages[0][0] == available_chat
    assert len(fake.poll_calls) == 2
    with connect(snapshot=True) as db:
        deliveries = db.execute("""
            SELECT chat_id, alert_id FROM telegram_alert_deliveries WHERE alert_id = %s ORDER BY chat_id
            """, (alert_id,)).fetchall()
    assert deliveries == [{"chat_id": available_chat, "alert_id": alert_id}]
