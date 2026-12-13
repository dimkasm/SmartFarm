from datetime import timedelta

from fastapi import APIRouter, Response
from psycopg import sql

from app import responses as dto
from app.api.monitoring import ZONE_FIELDS
from app.db import connect, items, lock_state
from app.errors import conflict, db_unavailable, error_responses, invalid, missing
from app.schemas import CropData, CropUpdate, RouteId, ZoneCreate, ZoneUpdate

router = APIRouter()
HISTORY = """
    SELECT EXISTS (SELECT FROM plantings WHERE zone_id = %(id)s)
        OR EXISTS (SELECT FROM alerts WHERE zone_id = %(id)s)
        OR EXISTS (SELECT FROM equipment_runs r JOIN equipment e ON e.id = r.equipment_id WHERE e.zone_id = %(id)s)
        OR EXISTS (SELECT FROM sensor_readings r JOIN sensors s ON s.id = r.sensor_id WHERE s.zone_id = %(id)s)
        AS exists
    """


def update_fields(db, table, row_id, fields):
    assignments = sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(key)) for key in fields)
    query = sql.SQL("UPDATE {} SET {} WHERE id = %s RETURNING *").format(sql.Identifier(table), assignments)
    row = db.execute(query, (*fields.values(), row_id)).fetchone()
    if row is None:
        raise missing()
    return row


def zone_by_id(db, row_id):
    row = db.execute(f"SELECT {ZONE_FIELDS} FROM v_zone_overview WHERE id = %s", (row_id,)).fetchone()
    if row is None:
        raise missing()
    return row


@router.get("/farm", response_model=dto.Farm)
def farm():
    with connect(snapshot=True) as db:
        result = db.execute("""
            SELECT f.id, f.name FROM farms f JOIN simulation_state s ON s.farm_id = f.id
            """).fetchone()
        if result is None:
            raise db_unavailable()
        params = (result["id"],)
        houses = db.execute("SELECT id, name FROM greenhouses WHERE farm_id = %s ORDER BY id", params)
        by_id = {h["id"]: {**h, "zones": []} for h in houses}
        zones = db.execute(f"SELECT {ZONE_FIELDS} FROM v_zone_overview WHERE farm_id = %s ORDER BY id", params)
        for zone in zones:
            by_id[zone["greenhouse_id"]]["zones"].append(zone)
        return {**result, "greenhouses": list(by_id.values())}


@router.post("/zones", status_code=201, response_model=dto.Zone, responses=error_responses(404, 409))
def create_zone(body: ZoneCreate):
    with connect() as db:
        state = lock_state(db)
        house = db.execute("SELECT id FROM greenhouses WHERE id = %s AND farm_id = %s",
                           (body.greenhouse_id, state["farm_id"])).fetchone()
        if not house:
            raise missing()
        row = db.execute("INSERT INTO zones (greenhouse_id, name, area_m2) VALUES (%s, %s, %s) RETURNING id",
                         (body.greenhouse_id, body.name, body.area_m2)).fetchone()
        return zone_by_id(db, row["id"])


@router.patch("/zones/{id}", response_model=dto.Zone, responses=error_responses(404, 409))
def edit_zone(id: RouteId, body: ZoneUpdate):
    with connect() as db:
        lock_state(db)
        old = zone_by_id(db, id)
        if body.area_m2 is not None and body.area_m2 != old["area_m2"]:
            if db.execute(HISTORY, {"id": id}).fetchone()["exists"]:
                raise conflict("HISTORY_EXISTS", "Площадь зоны с историей изменить нельзя.")
        update_fields(db, "zones", id, body.model_dump(exclude_unset=True))
        return zone_by_id(db, id)


@router.delete("/zones/{id}", status_code=204, responses=error_responses(404, 409))
def delete_zone(id: RouteId):
    with connect() as db:
        lock_state(db)
        zone_by_id(db, id)
        if db.execute(HISTORY, {"id": id}).fetchone()["exists"]:
            raise conflict("HISTORY_EXISTS", "Зона содержит историю.")
        db.execute("DELETE FROM zones WHERE id = %s", (id,))
    return Response(status_code=204)


@router.get("/crops", response_model=dto.Crops)
def list_crops():
    with connect() as db:
        return items(db.execute("SELECT * FROM crops ORDER BY id").fetchall())


def crop_by_id(db, row_id):
    crop = db.execute("SELECT * FROM crops WHERE id = %s", (row_id,)).fetchone()
    if crop is None:
        raise missing()
    return crop


def maturity_date(simulated_at, growth_days):
    # A PostgreSQL integer can exceed the range of an ISO datetime in the API.
    try:
        return simulated_at + timedelta(days=growth_days)
    except OverflowError:
        raise invalid("Срок роста выходит за допустимый диапазон дат.") from None


def check_thresholds(fields):
    if not (0 <= fields["moisture_min"] < fields["moisture_target"] < fields["moisture_max"] <= 100
            and fields["temp_min"] < fields["temp_target"] < fields["temp_max"]):
        raise invalid("Проверьте порядок порогов температуры и влажности.")


@router.post("/crops", status_code=201, response_model=dto.Crop, responses=error_responses(409))
def create_crop(body: CropData):
    fields = body.model_dump()
    check_thresholds(fields)
    with connect() as db:
        state = lock_state(db)
        maturity_date(state["simulated_at"], body.growth_days)
        return db.execute("""
            INSERT INTO crops (name, growth_days, yield_kg_m2, moisture_min, moisture_target, moisture_max,
                               temp_min, temp_target, temp_max)
            VALUES (%(name)s, %(growth_days)s, %(yield_kg_m2)s, %(moisture_min)s, %(moisture_target)s,
                    %(moisture_max)s, %(temp_min)s, %(temp_target)s, %(temp_max)s) RETURNING *
            """, fields).fetchone()


@router.patch("/crops/{id}", response_model=dto.Crop, responses=error_responses(404, 409))
def edit_crop(id: RouteId, body: CropUpdate):
    with connect() as db:
        state = lock_state(db)
        crop = crop_by_id(db, id)
        if body.growth_days is not None:
            maturity_date(state["simulated_at"], body.growth_days)
        fields = body.model_dump(exclude_unset=True)
        check_thresholds({**crop, **fields})
        return update_fields(db, "crops", id, fields)


@router.delete("/crops/{id}", status_code=204, responses=error_responses(404, 409))
def delete_crop(id: RouteId):
    with connect() as db:
        lock_state(db)
        if db.execute("DELETE FROM crops WHERE id = %s RETURNING id", (id,)).fetchone() is None:
            raise missing()
    return Response(status_code=204)
