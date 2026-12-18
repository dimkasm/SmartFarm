import re
from hashlib import sha256

LINK_CODE = re.compile(r"sf_[A-Za-z0-9_-]{32}")
USER_NAME = re.compile(r"[A-Za-z0-9_]{1,32}")


def digest(value: str) -> bytes:
    return sha256(value.encode("utf-8")).digest()


def claim_link(db, code: str, chat_id: int, username, bot_username: str | None) -> bool:
    if not bot_username or not LINK_CODE.fullmatch(code):
        return False
    username = username if isinstance(username, str) and USER_NAME.fullmatch(username) else None
    row = db.execute("""
        UPDATE telegram_profile_requests SET chat_id = %s, telegram_username = %s
        WHERE code_hash = %s AND bot_username = %s
            AND chat_id IS NULL AND expires_at > clock_timestamp()
        RETURNING request_id
        """, (chat_id, username, digest(code), bot_username)).fetchone()
    return row is not None
