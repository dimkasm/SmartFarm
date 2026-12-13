from fastapi import APIRouter

from app.db import connect
from app.errors import ApiError

router = APIRouter()


@router.get("/health")
def health():
    with connect() as db:
        if not db.execute("SELECT 1 FROM simulation_state").fetchone():
            raise ApiError(503, "DB_UNAVAILABLE", "База данных ещё не готова.")
    return {"status": "ok", "db": True}
