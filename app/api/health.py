from fastapi import APIRouter

from app import responses as dto
from app.db import connect
from app.errors import db_unavailable, error_responses

router = APIRouter()


@router.get("/health", response_model=dto.Health, responses=error_responses(500, 503))
def health():
    with connect() as db:
        ready = db.execute("""
            SELECT bool_and(s.farm_id IS NOT NULL AND b.farm_id IS NOT NULL)
                AND NOT EXISTS (
                    SELECT FROM zones z LEFT JOIN zone_state zs ON zs.zone_id = z.id WHERE zs.zone_id IS NULL
                ) AS ready
            FROM farms f LEFT JOIN simulation_state s ON s.farm_id = f.id
            LEFT JOIN resource_balances b ON b.farm_id = f.id
        """).fetchone()
        if not ready["ready"]:  # NULL if the database hasn't been seeded yet.
            raise db_unavailable()
    return {"status": "ok", "db": True}
