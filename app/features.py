from typing import Literal

from psycopg import sql
from pydantic import BaseModel

Feature = Literal["assistant_avatar", "ai_reports", "telegram_bot"]
FEATURE_COLUMNS = sql.SQL("assistant_avatar, ai_reports, telegram_bot")


class Features(BaseModel):
    assistant_avatar: bool
    ai_reports: bool
    telegram_bot: bool


def read_features(db) -> Features:
    row = db.execute(sql.SQL("SELECT {} FROM operator_features WHERE singleton").format(FEATURE_COLUMNS)).fetchone()
    return Features.model_validate(row)


def change_features(db, changes: dict[Feature, bool]) -> Features:
    row = db.execute(sql.SQL("""
        UPDATE operator_features SET
            assistant_avatar = coalesce(%(assistant_avatar)s, assistant_avatar),
            ai_reports = coalesce(%(ai_reports)s, ai_reports),
            telegram_bot = coalesce(%(telegram_bot)s, telegram_bot),
            telegram_alert_floor = CASE WHEN NOT telegram_bot AND %(telegram_bot)s IS TRUE
                THEN coalesce((SELECT max(id) FROM alerts), 0)
                ELSE telegram_alert_floor END
        WHERE singleton RETURNING {}
        """).format(FEATURE_COLUMNS), {
            "assistant_avatar": changes.get("assistant_avatar"),
            "ai_reports": changes.get("ai_reports"),
            "telegram_bot": changes.get("telegram_bot"),
        }).fetchone()
    if changes.get("telegram_bot") is False:
        db.execute("DELETE FROM telegram_profile_requests")
    return Features.model_validate(row)
