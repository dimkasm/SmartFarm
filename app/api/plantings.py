from fastapi import APIRouter

from app import responses as dto
from app.api.farm import maturity_date, zone_by_id
from app.api.monitoring import PLANTING
from app.db import connect, items, lock_state, resolve_farm
from app.errors import conflict, error_responses, missing
from app.schemas import FarmId, HarvestCreate, Input, PlantingCreate, PlantingStatus, PlantingUpdate, RouteId, ZoneFilter

router = APIRouter()
HARVEST_FIELDS = "id, planting_id, harvested_at, total_kg, waste_kg, total_kg - waste_kg AS good_kg"


def find_planting(db, planting_id, farm_id, *, active=False):
    row = db.execute(f"{PLANTING} WHERE p.id = %s AND g.farm_id = %s", (planting_id, farm_id)).fetchone()
    if row is None:
        raise missing()
    if active and row["status"] != "ACTIVE":
        raise conflict("INVALID_STATE", "Посадка уже завершена.")
    return row


@router.get("/plantings", response_model=dto.Plantings, responses=error_responses(404))
def list_plantings(zone_id: ZoneFilter = None, status: PlantingStatus | None = None, farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        farm_id = resolve_farm(db, farm)
        return items(db.execute(f"""
            {PLANTING} WHERE g.farm_id = %s AND (%s::bigint IS NULL OR p.zone_id = %s)
            AND (%s::text IS NULL OR p.status = %s) ORDER BY p.planted_at DESC, p.id DESC
            """, (farm_id, zone_id, zone_id, status, status)).fetchall())


@router.post("/plantings", status_code=201, response_model=dto.Planting, responses=error_responses(404, 409))
def plant(body: PlantingCreate, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        zone = zone_by_id(db, body.zone_id, state["farm_id"])
        if zone["active_planting_id"] is not None:
            raise conflict("ZONE_OCCUPIED", "В зоне уже есть активная посадка.")
        # A shared cultivar can be edited while another farm is planting.
        # Hold a shared row lock until its immutable snapshot has been inserted.
        crop = db.execute("SELECT * FROM crops WHERE id = %s FOR SHARE", (body.crop_id,)).fetchone()
        if crop is None:
            raise missing()
        at = state["simulated_at"]
        params = {
            **crop, **body.model_dump(), "at": at, "area": zone["area_m2"],
            "expected_at": maturity_date(at, crop["growth_days"]),
        }
        new = db.execute("""
            INSERT INTO plantings (zone_id, crop_id, quantity, planted_at, expected_at, expected_kg, area_m2_snapshot,
                                   moisture_min, moisture_target, moisture_max, temp_min, temp_target, temp_max)
            VALUES (%(zone_id)s, %(crop_id)s, %(quantity)s, %(at)s, %(expected_at)s,
                    %(area)s * %(yield_kg_m2)s, %(area)s, %(moisture_min)s, %(moisture_target)s, %(moisture_max)s,
                    %(temp_min)s, %(temp_target)s, %(temp_max)s)
            RETURNING *
            """, params).fetchone()
        return {**new, "crop_name": crop["name"]}


@router.patch("/plantings/{id}", response_model=dto.Planting, responses=error_responses(404, 409))
def change_quantity(id: RouteId, body: PlantingUpdate, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        find_planting(db, id, state["farm_id"], active=True)
        db.execute("UPDATE plantings SET quantity = %s WHERE id = %s", (body.quantity, id))
        return find_planting(db, id, state["farm_id"])


@router.post("/plantings/{id}/finish", response_model=dto.Planting, responses=error_responses(404, 409))
def finish(id: RouteId, body: Input, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        find_planting(db, id, state["farm_id"], active=True)
        db.execute("CALL finish_planting(%s, %s)", (id, state["simulated_at"]))
        return find_planting(db, id, state["farm_id"])


@router.get("/plantings/{id}/harvests", response_model=dto.Harvests, responses=error_responses(404))
def list_harvests(id: RouteId, farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        find_planting(db, id, resolve_farm(db, farm))
        return items(db.execute(
            f"SELECT {HARVEST_FIELDS} FROM harvests WHERE planting_id = %s ORDER BY harvested_at DESC, id DESC",
            (id,),
        ).fetchall())


@router.post("/plantings/{id}/harvests", status_code=201, response_model=dto.Harvest, responses=error_responses(404, 409))
def harvest(id: RouteId, body: HarvestCreate, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        find_planting(db, id, state["farm_id"], active=True)
        return db.execute(f"""
            INSERT INTO harvests (planting_id, harvested_at, total_kg, waste_kg) VALUES (%s, %s, %s, %s)
            RETURNING {HARVEST_FIELDS}
            """, (id, state["simulated_at"], body.total_kg, body.waste_kg)).fetchone()
