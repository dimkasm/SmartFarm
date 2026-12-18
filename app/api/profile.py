from secrets import token_urlsafe
from uuid import UUID, uuid4

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field, StrictBool

from app.db import connect
from app.errors import conflict, error_responses
from app.features import Feature, Features, change_features, read_features
from app.responses import Timestamp
from app.schemas import Input
from app.settings import telegram_bot_username
from app.telegram.linking import digest

router = APIRouter(prefix="/profile")
ACTIVE_LINK = """
    SELECT chat_id::text AS chat_id, telegram_username
    FROM telegram_profile_links WHERE operator_name = %s AND disconnected_at IS NULL
"""


class TelegramAccount(BaseModel):
    chat_id: str
    telegram_username: str | None


class PendingLink(BaseModel):
    request_id: UUID
    expires_at: Timestamp
    account: TelegramAccount | None


class TelegramProfile(BaseModel):
    bot_username: str | None
    account: TelegramAccount | None
    pending: PendingLink | None


class LinkURL(BaseModel):
    url: str
    expires_at: Timestamp


class ConfirmLink(Input):
    request_id: UUID


class FeatureChange(Input):
    feature: Feature
    enabled: StrictBool


class FeatureBatch(Input):
    changes: dict[Feature, StrictBool] = Field(min_length=1, max_length=3)


@router.get("/features", response_model=Features)
def get_features():
    with connect(snapshot=True) as db:
        return read_features(db)


@router.patch("/features", response_model=Features)
def update_feature(body: FeatureChange | FeatureBatch):
    changes = body.changes if isinstance(body, FeatureBatch) else {body.feature: body.enabled}
    with connect() as db:
        return change_features(db, changes)


def _session(request: Request):
    operator = request.app.state.auth.settings.username
    return operator, digest(request.headers["authorization"].split()[-1])


def _lock(db, operator: str):
    db.execute("SELECT pg_advisory_xact_lock(161803401, hashtext(%s))", (operator,))


def _require_telegram(db):
    # Pairing and turning the bot off must agree on which requests can survive.
    row = db.execute("SELECT telegram_bot FROM operator_features WHERE singleton FOR SHARE").fetchone()
    if not row["telegram_bot"]:
        raise conflict("TELEGRAM_DISABLED", "Включите Telegram-бота в настройках профиля.")


@router.get("/telegram", response_model=TelegramProfile)
def telegram_profile(request: Request):
    operator, session_hash = _session(request)
    bot_username = telegram_bot_username()
    with connect(snapshot=True) as db:
        account = db.execute(ACTIVE_LINK, (operator,)).fetchone()
        pending = db.execute("""
            SELECT request_id, expires_at, chat_id::text AS chat_id, telegram_username
            FROM telegram_profile_requests WHERE operator_name = %s AND session_hash = %s
                AND bot_username = %s AND expires_at > clock_timestamp()
            """, (operator, session_hash, bot_username.lower() if bot_username else None)).fetchone()
    if pending is not None:
        chat_id, username = pending.pop("chat_id"), pending.pop("telegram_username")
        pending["account"] = TelegramAccount(chat_id=chat_id, telegram_username=username) if chat_id else None
    return TelegramProfile(bot_username=bot_username, account=account, pending=pending)


@router.post("/telegram/link", response_model=LinkURL, responses=error_responses(409))
def start_link(request: Request):
    bot_username = telegram_bot_username()
    if not bot_username:
        raise conflict("TELEGRAM_UNAVAILABLE", "Требуется настроить бота SmartFarm.")
    operator, session_hash = _session(request)
    code = "sf_" + token_urlsafe(24)
    with connect() as db:
        _lock(db, operator)
        _require_telegram(db)
        if db.execute(ACTIVE_LINK, (operator,)).fetchone():
            raise conflict("TELEGRAM_ALREADY_LINKED", "Telegram уже подключён к профилю.")
        created = db.execute("""
            INSERT INTO telegram_profile_requests
                (operator_name, request_id, code_hash, session_hash, bot_username, expires_at)
            VALUES (%s, %s, %s, %s, %s, clock_timestamp() + interval '10 minutes')
            ON CONFLICT (operator_name) DO UPDATE SET request_id = EXCLUDED.request_id,
                code_hash = EXCLUDED.code_hash, session_hash = EXCLUDED.session_hash,
                bot_username = EXCLUDED.bot_username, expires_at = EXCLUDED.expires_at,
                chat_id = NULL, telegram_username = NULL
            RETURNING expires_at
            """, (operator, uuid4(), digest(code), session_hash, bot_username.lower())).fetchone()
    return LinkURL(url=f"https://t.me/{bot_username}?start={code}", expires_at=created["expires_at"])


@router.post("/telegram/confirm", response_model=TelegramAccount, responses=error_responses(409))
def confirm_link(body: ConfirmLink, request: Request):
    operator, session_hash = _session(request)
    bot_username = telegram_bot_username()
    with connect() as db:
        _lock(db, operator)
        _require_telegram(db)
        claimed = db.execute("""
            DELETE FROM telegram_profile_requests WHERE operator_name = %s AND session_hash = %s
                AND request_id = %s AND bot_username = %s AND expires_at > clock_timestamp()
                AND chat_id IS NOT NULL
            RETURNING chat_id, telegram_username
            """, (operator, session_hash, body.request_id, bot_username.lower() if bot_username else None)).fetchone()
        if claimed is None:
            raise conflict("TELEGRAM_LINK_EXPIRED", "Откройте новую ссылку на бота и повторите подключение.")
        account = db.execute("""
            INSERT INTO telegram_profile_links (chat_id, operator_name, telegram_username)
            VALUES (%s, %s, %s)
            ON CONFLICT (chat_id) DO UPDATE SET operator_name = EXCLUDED.operator_name,
                telegram_username = EXCLUDED.telegram_username,
                connected_at = clock_timestamp(), disconnected_at = NULL
            WHERE telegram_profile_links.disconnected_at IS NOT NULL
            RETURNING chat_id::text AS chat_id, telegram_username
            """, (claimed["chat_id"], operator, claimed["telegram_username"])).fetchone()
        if account is None:
            raise conflict("TELEGRAM_ALREADY_LINKED", "Этот Telegram уже подключён к профилю.")
    return account


@router.delete("/telegram", status_code=204)
def disconnect(request: Request):
    operator, _ = _session(request)
    with connect() as db:
        _lock(db, operator)
        account = db.execute("""
            UPDATE telegram_profile_links
            SET disconnected_at = clock_timestamp(), telegram_username = NULL
            WHERE operator_name = %s AND disconnected_at IS NULL RETURNING chat_id
            """, (operator,)).fetchone()
        db.execute("DELETE FROM telegram_profile_requests WHERE operator_name = %s", (operator,))
        if account is not None:
            db.execute("DELETE FROM telegram_chat_preferences WHERE chat_id = %s", (account["chat_id"],))
