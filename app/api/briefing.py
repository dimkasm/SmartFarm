from fastapi import APIRouter
from starlette.concurrency import run_in_threadpool

from app import responses as dto
from app.briefing.graph import generate_briefing
from app.briefing.models import Briefing
from app.briefing.snapshot import load_snapshot
from app.db import connect, resolve_farm
from app.errors import error_responses, missing
from app.schemas import FarmId, RouteId

router = APIRouter()


@router.get("/farms/{farm_id}/briefing", responses=error_responses(404))
async def farm_briefing(farm_id: RouteId) -> Briefing:
    snapshot = await run_in_threadpool(load_snapshot, farm_id)
    return await generate_briefing(snapshot)


@router.get("/zones/{zone_id}/irrigation/{run_id}", response_model=dto.IrrigationRecord, responses=error_responses(404))
def irrigation_record(zone_id: RouteId, run_id: RouteId, farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        record = db.execute("""
            SELECT r.id, r.started_at, r.ended_at, r.mode FROM equipment_runs r
            JOIN equipment e ON e.id = r.equipment_id AND e.kind = 'PUMP'
            JOIN zones z ON z.id = e.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id
            WHERE g.farm_id = %s AND z.id = %s AND r.id = %s
            """, (resolve_farm(db, farm), zone_id, run_id)).fetchone()
        if record is None:
            raise missing()
        return record


@router.get("/zones/{zone_id}/readings/{reading_id}", response_model=dto.Reading, responses=error_responses(404))
def reading_record(zone_id: RouteId, reading_id: RouteId, farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        record = db.execute("""
            SELECT s.id AS sensor_id, s.kind, r.measured_at, r.value FROM sensor_readings r
            JOIN sensors s ON s.id = r.sensor_id JOIN zones z ON z.id = s.zone_id
            JOIN greenhouses g ON g.id = z.greenhouse_id
            WHERE g.farm_id = %s AND z.id = %s AND r.id = %s
            """, (resolve_farm(db, farm), zone_id, reading_id)).fetchone()
        if record is None:
            raise missing()
        return record
