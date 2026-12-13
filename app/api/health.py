from fastapi import APIRouter

from app import responses as dto
from app.db import connect, require_state
from app.errors import error_responses

router = APIRouter()


@router.get("/health", response_model=dto.Health, responses=error_responses(500, 503))
def health():
    with connect() as db:
        require_state(db)
    return {"status": "ok", "db": True}
