import json
import logging
import os
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import psycopg

from app.briefing.rules import ALERT_CHECKS, ALERT_TITLES, build_briefing
from app.briefing.snapshot import load_snapshot
from app.db import connect, open_connection
from app.telegram.linking import LINK_CODE, claim_link

logger = logging.getLogger(__name__)

BOT_LOCK = 161803400
POLL_TIMEOUT = 30
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
MAX_TELEGRAM_TEXT = 3900
CHAT_ID_PATTERN = re.compile(r"[1-9][0-9]{0,18}\Z")
COMMAND_PATTERN = re.compile(r"/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+(.*))?\Z", re.DOTALL)
FARM_ID_PATTERN = re.compile(r"[1-9][0-9]{0,18}\Z")

HELP_TEXT = (
    "Команды SmartFarm:\n"
    "/farms — активные фермы\n"
    "/use <id> — выбрать ферму для сводки без ID\n"
    "/briefing [id] — сводка по ферме\n"
    "/subscribe <id> — подписаться на новые критические события\n"
    "/unsubscribe [id] — отменить подписку\n"
    "/subscriptions — мои подписки"
)


@dataclass(frozen=True)
class TelegramSettings:
    token: str = field(repr=False)
    allowed_chat_ids: frozenset[int]

    @classmethod
    def from_env(cls):
        token = os.environ.get("SMARTFARM_TELEGRAM_BOT_TOKEN", "")
        if not token or len(token) > 4096 or any(not char.isprintable() or char.isspace() for char in token):
            raise RuntimeError("Укажите SMARTFARM_TELEGRAM_BOT_TOKEN без пробелов и управляющих символов.")

        raw_ids = os.environ.get("SMARTFARM_TELEGRAM_ALLOWED_CHAT_IDS", "")
        parts = [part.strip() for part in raw_ids.split(",") if part.strip()]
        chat_ids = set()
        for value in parts:
            if not CHAT_ID_PATTERN.fullmatch(value):
                raise RuntimeError("SMARTFARM_TELEGRAM_ALLOWED_CHAT_IDS должен содержать положительные ID частных чатов.")
            chat_id = int(value)
            if not -(2**63) <= chat_id <= 2**63 - 1:
                raise RuntimeError("ID чата Telegram выходит за диапазон PostgreSQL bigint.")
            chat_ids.add(chat_id)
        return cls(token=token, allowed_chat_ids=frozenset(chat_ids))


class TelegramAPIError(RuntimeError):
    def __init__(self, method: str, retry_after: int | None = None, error_code: int | None = None):
        self.method = method
        self.retry_after = retry_after
        self.error_code = error_code
        super().__init__(f"Telegram Bot API request failed: {method}")


class TelegramAPI:
    """Small Bot API client; error text never includes the token-bearing request URL."""

    def __init__(self, token: str, *, opener=None):
        self._token = token
        self._opener = opener or urllib.request.urlopen

    def _call(self, method: str, payload: dict[str, Any] | None = None, *, timeout: int = 20):
        request = urllib.request.Request(
            f"https://api.telegram.org/bot{self._token}/{method}",
            data=json.dumps(payload or {}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            response = self._opener(request, timeout=timeout)
            with response:
                raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise TelegramAPIError(method)
            result = json.loads(raw)
        except urllib.error.HTTPError as exc:
            try:
                body = exc.read(MAX_RESPONSE_BYTES + 1)
                result = json.loads(body) if len(body) <= MAX_RESPONSE_BYTES else {}
            except Exception:
                result = {}
            retry_after = _retry_after(result)
            error_code = _error_code(result) or (exc.code if type(exc.code) is int else None)
            raise TelegramAPIError(method, retry_after, error_code) from None
        except TelegramAPIError:
            raise
        except Exception:
            raise TelegramAPIError(method) from None

        if not isinstance(result, dict) or result.get("ok") is not True:
            raise TelegramAPIError(method, _retry_after(result), _error_code(result))
        return result.get("result")

    def get_me(self) -> dict[str, Any]:
        result = self._call("getMe")
        if not isinstance(result, dict):
            raise TelegramAPIError("getMe")
        return result

    def get_updates(self, offset: int, *, timeout: int = POLL_TIMEOUT) -> list[dict[str, Any]]:
        payload: dict[str, Any] = {"timeout": timeout, "limit": 100, "allowed_updates": ["message"]}
        if offset > 0:
            payload["offset"] = offset
        result = self._call("getUpdates", payload, timeout=timeout + 15)
        if not isinstance(result, list) or any(not isinstance(item, dict) for item in result):
            raise TelegramAPIError("getUpdates")
        return result

    def send_message(self, chat_id: int, text: str):
        result = self._call("sendMessage", {"chat_id": chat_id, "text": text}, timeout=20)
        if not isinstance(result, dict):
            raise TelegramAPIError("sendMessage")
        return result


@dataclass(frozen=True)
class OutboundMessage:
    chat_id: int
    text: str


class TelegramBot:
    def __init__(self, settings: TelegramSettings, *, api: TelegramAPI | None = None,
                 poll_timeout: int = POLL_TIMEOUT):
        self.settings = settings
        self.api = api or TelegramAPI(settings.token)
        self.poll_timeout = poll_timeout
        self.bot_username: str | None = None
        self._permanently_failed_chat_ids: set[int] = set()

    def run(self):
        lock_connection = open_connection(autocommit=True)
        try:
            acquired = lock_connection.execute("SELECT pg_try_advisory_lock(%s) AS acquired", (BOT_LOCK,)).fetchone()["acquired"]
            if not acquired:
                raise RuntimeError("Экземпляр Telegram-бота уже запущен.")
            me = self.api.get_me()
            username = me.get("username")
            if not isinstance(username, str) or not username:
                raise RuntimeError("Telegram Bot API не вернул имя бота.")
            self.bot_username = username.casefold()
            logger.info("SmartFarm Telegram bot started")
            while True:
                try:
                    self.run_once()
                except TelegramAPIError as exc:
                    logger.warning("Telegram API request failed (%s)", exc.method)
                    time.sleep(min(max(exc.retry_after or 5, 1), 60))
                except psycopg.Error as exc:
                    logger.warning("Telegram database operation failed (%s)", type(exc).__name__)
                    time.sleep(5)
                except Exception as exc:
                    logger.error("Telegram bot iteration failed (%s)", type(exc).__name__)
                    time.sleep(5)
        finally:
            lock_connection.close()

    def run_once(self):
        self.deliver_pending_notifications()
        updates = self.api.get_updates(self._next_update_id(), timeout=self.poll_timeout)
        updates.sort(key=lambda update: update.get("update_id") if type(update.get("update_id")) is int else -1)
        for update in updates:
            self.handle_update(update)

    def handle_update(self, update: dict[str, Any]):
        outbound = self.process_update(update)
        if outbound is not None:
            # Command state and update offset are committed before the reply. A reply failure
            # cannot replay an already applied subscription or farm selection.
            self._send_if_enabled(outbound.chat_id, outbound.text)

    def process_update(self, update: dict[str, Any]) -> OutboundMessage | None:
        update_id = update.get("update_id")
        if type(update_id) is not int or update_id < 0 or update_id >= 2**63 - 1:
            raise TelegramAPIError("getUpdates")

        message = update.get("message")
        chat_id = None
        if isinstance(message, dict):
            chat = message.get("chat")
            candidate = chat.get("id") if isinstance(chat, dict) else None
            sender = message.get("from")
            sender_id = sender.get("id") if isinstance(sender, dict) else None
            if (isinstance(chat, dict) and chat.get("type") == "private"
                    and type(candidate) is int and candidate > 0 and candidate <= 2**63 - 1
                    and type(sender_id) is int and sender_id == candidate):
                chat_id = candidate

        with connect() as db:
            state = db.execute("SELECT next_update_id FROM telegram_bot_state WHERE singleton = true").fetchone()
            if state is None:
                raise RuntimeError("Не инициализировано состояние Telegram-бота.")
            if update_id < state["next_update_id"]:
                return None

            outbound = None
            if chat_id is not None and db.execute("""
                SELECT telegram_bot FROM operator_features WHERE singleton FOR SHARE
                """).fetchone()["telegram_bot"]:
                outbound = self._dispatch(db, chat_id, message.get("text"), sender.get("username"))

            db.execute("""
                UPDATE telegram_bot_state
                SET next_update_id = GREATEST(next_update_id, %s), updated_at = clock_timestamp()
                WHERE singleton = true
                """, (update_id + 1,))
        return outbound

    def _dispatch(self, db, chat_id: int, text: Any, username: Any) -> OutboundMessage | None:
        if not isinstance(text, str) or len(text) > MAX_TELEGRAM_TEXT:
            return None
        parsed = _parse_command(text)
        if parsed is None:
            return None
        command, mention, argument = parsed
        if mention is not None and (self.bot_username is None or mention.casefold() != self.bot_username):
            return None

        command = command.casefold()
        if command == "start" and LINK_CODE.fullmatch(argument.strip()):
            claimed = claim_link(db, argument.strip(), chat_id, username, self.bot_username)
            reply = ("Вернитесь в SmartFarm и подтвердите подключение в профиле." if claimed
                     else "Ссылка недействительна или уже использована. Проверьте раздел Telegram в профиле SmartFarm.")
            return OutboundMessage(chat_id, reply)

        link = db.execute("""
            SELECT disconnected_at IS NULL AS connected FROM telegram_profile_links
            WHERE chat_id = %s FOR SHARE
            """, (chat_id,)).fetchone()
        permitted = link["connected"] if link is not None else chat_id in self.settings.allowed_chat_ids
        if not permitted:
            if command == "start" and not argument.strip():
                return OutboundMessage(chat_id, "Откройте Профиль → Telegram в SmartFarm, чтобы подключить этот чат.")
            return None

        reply = self._command(db, chat_id, command, argument)
        return OutboundMessage(chat_id, _limit_text(reply)) if reply else None

    def _command(self, db, chat_id: int, command: str, argument: str) -> str | None:
        args = argument.strip()
        if command in {"start", "help"}:
            return HELP_TEXT if not args else "Формат: /help"
        if command == "farms":
            if args:
                return "Формат: /farms"
            rows = db.execute("""
                SELECT f.id, f.name FROM farms f JOIN simulation_state s ON s.farm_id = f.id
                ORDER BY f.id LIMIT 50
                """).fetchall()
            if not rows:
                return "Активных ферм нет. Архивные фермы недоступны для команд бота."
            lines = ["Активные фермы:"]
            for row in rows:
                lines.append(f'{row["id"]} — {_clean_line(row["name"])}')
            if len(rows) == 50:
                lines.append("Показаны первые 50 ферм.")
            return "\n".join(lines)
        if command == "use":
            farm_id = _farm_argument(args)
            if farm_id is None:
                return "Формат: /use <farm_id>"
            farm = _active_farm(db, farm_id)
            if farm is None:
                return "Ферма недоступна или архивирована. Посмотрите список через /farms."
            db.execute("""
                INSERT INTO telegram_chat_preferences (chat_id, selected_farm_id)
                VALUES (%s, %s)
                ON CONFLICT (chat_id) DO UPDATE SET
                    selected_farm_id = EXCLUDED.selected_farm_id,
                    updated_at = clock_timestamp()
                """, (chat_id, farm_id))
            return f'Ферма выбрана: {_clean_line(farm["name"])} (ID {farm_id}).'
        if command == "briefing":
            farm_id = _farm_argument(args)
            if args and farm_id is None:
                return "Формат: /briefing [farm_id]"
            if farm_id is None:
                selected = db.execute("""
                    SELECT selected_farm_id FROM telegram_chat_preferences WHERE chat_id = %s
                    """, (chat_id,)).fetchone()
                farm_id = selected["selected_farm_id"] if selected else None
            if farm_id is None:
                return "Сначала выберите ферму: /use <farm_id>. Список: /farms."
            farm = _active_farm(db, farm_id)
            if farm is None:
                return "Ферма недоступна или архивирована. Посмотрите список через /farms."
            snapshot = load_snapshot(farm_id)
            if snapshot.simulated_at is None:
                return "Архивная ферма недоступна для команд бота."
            return format_briefing(build_briefing(snapshot))
        if command == "subscribe":
            farm_id = _farm_argument(args)
            if args and farm_id is None:
                return "Формат: /subscribe [farm_id]"
            if farm_id is None:
                selected = db.execute("""
                    SELECT selected_farm_id FROM telegram_chat_preferences WHERE chat_id = %s
                    """, (chat_id,)).fetchone()
                farm_id = selected["selected_farm_id"] if selected else None
            if farm_id is None:
                return "Укажите ферму: /subscribe <farm_id> или сначала выполните /use <farm_id>."
            farm = _active_farm(db, farm_id)
            if farm is None:
                return "Ферма недоступна или архивирована. Посмотрите список через /farms."
            db.execute("""
                INSERT INTO telegram_chat_preferences (chat_id)
                VALUES (%s) ON CONFLICT (chat_id) DO NOTHING
                """, (chat_id,))
            subscribed = db.execute("""
                INSERT INTO telegram_farm_subscriptions (chat_id, farm_id, after_alert_id)
                SELECT %s, %s, coalesce(max(a.id), 0)
                FROM alerts a WHERE a.farm_id = %s
                ON CONFLICT (chat_id, farm_id) DO NOTHING
                RETURNING farm_id
                """, (chat_id, farm_id, farm_id)).fetchone()
            if subscribed is None:
                return f'Подписка на ферму «{_clean_line(farm["name"])}» уже включена.'
            return (f'Подписка включена: {_clean_line(farm["name"])}. '
                    "Новые критические события будут приходить сюда.")
        if command == "unsubscribe":
            farm_id = _farm_argument(args)
            if args and farm_id is None:
                return "Формат: /unsubscribe [farm_id]"
            if farm_id is None:
                selected = db.execute("""
                    SELECT selected_farm_id FROM telegram_chat_preferences WHERE chat_id = %s
                    """, (chat_id,)).fetchone()
                farm_id = selected["selected_farm_id"] if selected else None
            if farm_id is None:
                return "Укажите ферму: /unsubscribe <farm_id> или сначала выполните /use <farm_id>."
            removed = db.execute("""
                DELETE FROM telegram_farm_subscriptions WHERE chat_id = %s AND farm_id = %s
                RETURNING farm_id
                """, (chat_id, farm_id)).fetchone()
            if removed is None:
                return "Подписка на эту ферму не найдена. Список: /subscriptions."
            return f"Подписка на ферму ID {farm_id} отменена."
        if command == "subscriptions":
            if args:
                return "Формат: /subscriptions"
            rows = db.execute("""
                SELECT f.id, f.name FROM telegram_farm_subscriptions s
                JOIN farms f ON f.id = s.farm_id
                JOIN simulation_state state ON state.farm_id = f.id
                WHERE s.chat_id = %s ORDER BY f.id
                """, (chat_id,)).fetchall()
            if not rows:
                return "Активных подписок нет. Включить: /subscribe <farm_id>."
            return "Подписки:\n" + "\n".join(f'{row["id"]} — {_clean_line(row["name"])}' for row in rows)
        return "Неизвестная команда. Используйте /help."

    def _next_update_id(self) -> int:
        with connect(snapshot=True) as db:
            row = db.execute("SELECT next_update_id FROM telegram_bot_state WHERE singleton = true").fetchone()
            if row is None:
                raise RuntimeError("Не инициализировано состояние Telegram-бота.")
            return row["next_update_id"]

    def deliver_pending_notifications(self):
        with connect(snapshot=True) as db:
            candidates = db.execute("""
                SELECT s.chat_id, s.farm_id, a.id AS alert_id, a.code, a.status, a.opened_at,
                       f.name AS farm_name, g.name AS greenhouse_name, z.name AS zone_name
                FROM telegram_farm_subscriptions s
                CROSS JOIN operator_features config
                JOIN farms f ON f.id = s.farm_id
                JOIN simulation_state state ON state.farm_id = f.id
                JOIN alerts a ON a.farm_id = s.farm_id AND a.id > s.after_alert_id
                               AND a.severity = 'CRITICAL'
                LEFT JOIN zones z ON z.id = a.zone_id
                LEFT JOIN greenhouses g ON g.id = z.greenhouse_id
                LEFT JOIN telegram_alert_deliveries d
                       ON d.chat_id = s.chat_id AND d.alert_id = a.id
                LEFT JOIN telegram_profile_links l ON l.chat_id = s.chat_id
                WHERE config.telegram_bot AND a.id > config.telegram_alert_floor AND d.alert_id IS NULL AND (
                    (l.chat_id IS NOT NULL AND l.disconnected_at IS NULL)
                    OR (l.chat_id IS NULL AND s.chat_id = ANY(%s))
                )
                ORDER BY a.id, s.chat_id
                """, (list(self.settings.allowed_chat_ids),)).fetchall()

        for row in candidates:
            if row["chat_id"] in self._permanently_failed_chat_ids:
                continue
            try:
                if not self._send_if_enabled(row["chat_id"], format_alert_notification(row), alert_id=row["alert_id"]):
                    continue
            except TelegramAPIError as exc:
                if exc.error_code in {400, 403}:
                    # The recipient may have blocked the bot or the chat may no longer exist.
                    # Keep the event undelivered and continue polling for other chats.
                    self._permanently_failed_chat_ids.add(row["chat_id"])
                    logger.warning("Telegram notification permanently unavailable for one chat (error %d)", exc.error_code)
                    continue
                logger.warning("Telegram notification failed (%s)", exc.method)
                raise
            except Exception as exc:
                # Failures do not create a delivery row; the next poll can retry the same event.
                logger.warning("Telegram notification failed (%s)", type(exc).__name__)
                raise
            with connect() as db:
                db.execute("""
                    INSERT INTO telegram_alert_deliveries (chat_id, alert_id)
                    VALUES (%s, %s) ON CONFLICT (chat_id, alert_id) DO NOTHING
                    """, (row["chat_id"], row["alert_id"]))

    def _send_if_enabled(self, chat_id: int, text: str, *, alert_id: int | None = None) -> bool:
        # A long notification batch may already be queued when the operator pauses the bot.
        with connect(snapshot=True) as db:
            config = db.execute("SELECT telegram_bot, telegram_alert_floor FROM operator_features WHERE singleton").fetchone()
        if not config["telegram_bot"] or (alert_id is not None and alert_id <= config["telegram_alert_floor"]):
            return False
        try:
            self.api.send_message(chat_id, text)
        except TelegramAPIError as exc:
            if exc.error_code in {400, 403}:
                self._permanently_failed_chat_ids.add(chat_id)
            raise
        self._permanently_failed_chat_ids.discard(chat_id)
        return True


def _parse_command(text: str) -> tuple[str, str | None, str] | None:
    match = COMMAND_PATTERN.fullmatch(text.strip())
    if match is None:
        return None
    command, mention, argument = match.groups()
    return command, mention, argument or ""


def _farm_argument(value: str) -> int | None:
    if not value:
        return None
    if not FARM_ID_PATTERN.fullmatch(value):
        return None
    farm_id = int(value)
    if farm_id > 2**63 - 1:
        return None
    return farm_id


def _active_farm(db, farm_id: int):
    return db.execute("""
        SELECT f.id, f.name FROM farms f JOIN simulation_state s ON s.farm_id = f.id
        WHERE f.id = %s
        """, (farm_id,)).fetchone()


def _retry_after(payload: Any) -> int | None:
    if not isinstance(payload, dict):
        return None
    parameters = payload.get("parameters")
    value = parameters.get("retry_after") if isinstance(parameters, dict) else None
    if type(value) is int and 0 <= value <= 3600:
        return value
    return None


def _error_code(payload: Any) -> int | None:
    if not isinstance(payload, dict):
        return None
    value = payload.get("error_code")
    return value if type(value) is int and 100 <= value <= 599 else None


def _clean_line(value: Any, limit: int = 180) -> str:
    if value is None:
        return ""
    cleaned = "".join(char if char.isprintable() and char not in "\r\n\t" else " " for char in str(value))
    return " ".join(cleaned.split())[:limit]


def _format_timestamp(value: datetime | None) -> str:
    if value is None:
        return "нет данных"
    return value.astimezone(UTC).strftime("%Y-%m-%d %H:%M UTC")


def _format_decimal(value: Decimal | None) -> str:
    if value is None:
        return "нет данных"
    rendered = format(value, "f")
    if "." in rendered:
        rendered = rendered.rstrip("0").rstrip(".")
    return rendered


def _limit_text(text: str) -> str:
    if len(text) <= MAX_TELEGRAM_TEXT:
        return text
    return text[: MAX_TELEGRAM_TEXT - 1].rstrip() + "…"


def format_briefing(briefing) -> str:
    lines = [
        f'Сводка · {_clean_line(briefing.farm_name)} (ID {briefing.farm_id})',
        f'Данные на: {_format_timestamp(briefing.data_as_of)}',
    ]
    if briefing.water is not None:
        lines.append(f'Остаток воды: {_format_decimal(briefing.water.value)} л')
    lines.append("Предупреждения:")
    if not briefing.items:
        lines.append("Событий по правилам сводки нет.")
    for index, item in enumerate(briefing.items, start=1):
        label = "Критично" if item.priority == "high" else "Внимание"
        lines.append(f"{index}. {label}: {_clean_line(item.title)}")
        lines.append(_clean_line(item.explanation, limit=400))
    if briefing.completeness != "complete" and briefing.unavailable:
        lines.append("Проверка данных ограничена: " + _clean_line(briefing.unavailable[0], limit=300))
    return _limit_text("\n".join(lines))


def format_alert_notification(row: dict[str, Any]) -> str:
    title = ALERT_TITLES.get(row["code"], "Критическое событие")
    status = {"OPEN": "открыто", "ACKNOWLEDGED": "подтверждено", "RESOLVED": "закрыто"}.get(
        row["status"], "изменено"
    )
    lines = [
        f'Критическое событие · {_clean_line(row["farm_name"])} (ID {row["farm_id"]})',
        _clean_line(title),
    ]
    if row.get("greenhouse_name") or row.get("zone_name"):
        location = " / ".join(filter(None, (_clean_line(row.get("greenhouse_name")), _clean_line(row.get("zone_name")))))
        lines.append(f"Зона: {location}")
    lines.extend((f"Состояние: {status}", f'Время: {_format_timestamp(row["opened_at"])}'))
    check = ALERT_CHECKS.get(row["code"])
    if check:
        lines.append(_clean_line(check, limit=400))
    lines.append(f'Сводка: /briefing {row["farm_id"]}')
    return _limit_text("\n".join(lines))
