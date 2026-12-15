from datetime import timedelta

from fastapi import APIRouter, Response
from psycopg import sql

from app import responses as dto
from app.api.monitoring import ZONE_FIELDS, ZONE_SOURCE
from app.db import connect, items, lock_state
from app.errors import conflict, db_unavailable, error_responses, invalid, missing
from app.schemas import CropData, CropUpdate, FarmData, FarmId, GreenhouseData, GreenhouseUpdate, RouteId, ZoneCreate, ZoneUpdate

router = APIRouter()
ZONE_HISTORY = """
    EXISTS (SELECT FROM plantings WHERE zone_id = {zone})
    OR EXISTS (SELECT FROM alerts WHERE zone_id = {zone})
    OR EXISTS (SELECT FROM sensor_readings r JOIN sensors s ON s.id = r.sensor_id WHERE s.zone_id = {zone})
"""


def update_fields(db, table, row_id, fields):
    assignments = sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(key)) for key in fields)
    query = sql.SQL("UPDATE {} SET {} WHERE id = %s RETURNING *").format(sql.Identifier(table), assignments)
    row = db.execute(query, (*fields.values(), row_id)).fetchone()
    if row is None:
        raise missing()
    return row


def zone_by_id(db, row_id, farm_id):
    row = db.execute(f"SELECT {ZONE_FIELDS} {ZONE_SOURCE} WHERE z.id = %s AND g.farm_id = %s",
                     (row_id, farm_id)).fetchone()
    if row is None:
        raise missing()
    if row["id"] is None:
        raise db_unavailable()
    return row


def greenhouse(db, house_id, farm_id):
    house = db.execute("""
        SELECT id, name, area_m2, layout_version FROM greenhouses
        WHERE id = %s AND farm_id = %s
        """, (house_id, farm_id)).fetchone()
    if house is None:
        raise missing()
    return house


def zones_for_houses(db, house_ids):
    history = ZONE_HISTORY.format(zone="v.id")
    rows = db.execute(f"""
        SELECT {ZONE_FIELDS}, ({history}) AS has_history
        {ZONE_SOURCE} WHERE z.greenhouse_id = ANY(%s) ORDER BY z.id
        """, (house_ids,)).fetchall()
    if any(row["id"] is None for row in rows):
        raise db_unavailable()
    return rows


def insert_zone(db, house_id, name, area):
    return db.execute("INSERT INTO zones (greenhouse_id, name, area_m2) VALUES (%s, %s, %s) RETURNING id",
                      (house_id, name, area)).fetchone()["id"]


def check_capacity(capacity, used):
    if capacity is not None and used > capacity:
        raise conflict("AREA_EXCEEDED", "Сумма площадей зон превышает площадь теплицы.")


def bump_layout(db, house_id):
    db.execute("UPDATE greenhouses SET layout_version = layout_version + 1 WHERE id = %s", (house_id,))


def has_history(db, zone_id):
    history = ZONE_HISTORY.format(zone="zone.id")
    return db.execute(f"SELECT ({history}) AS exists FROM zones zone WHERE zone.id = %s",
                      (zone_id,)).fetchone()["exists"]


def validate_layout(body):
    check_capacity(body.area_m2, sum(zone.area_m2 for zone in body.zones))
    if len({zone.name for zone in body.zones}) != len(body.zones):
        raise conflict("DUPLICATE_NAME", "Названия зон в теплице должны различаться.")


def farm_catalogs(db, farm):
    """Three SELECTs for either a single farm or the whole catalog, including empty houses."""
    rows = db.execute("""
        SELECT f.id, f.name, s.farm_id AS state_id
        FROM farms f LEFT JOIN simulation_state s ON s.farm_id = f.id
        WHERE %s OR f.id = coalesce(%s::bigint, (SELECT min(id) FROM farms))
        ORDER BY f.id
        """, (farm == "all", None if farm == "all" else farm))
    farms = {}
    for row in rows:
        if row.pop("state_id") is None:
            raise db_unavailable()
        farms[row["id"]] = {**row, "greenhouses": []}
    if not farms and farm != "all":
        raise missing()

    houses = {}
    for row in db.execute("""
        SELECT id, farm_id, name, area_m2, layout_version FROM greenhouses
        WHERE farm_id = ANY(%s) ORDER BY id
    """, (list(farms),)):
        farm_id = row.pop("farm_id")
        houses[row["id"]] = {**row, "zones": []}
        farms[farm_id]["greenhouses"].append(houses[row["id"]])
    for zone in zones_for_houses(db, list(houses)):
        houses[zone["greenhouse_id"]]["zones"].append(zone)
    return list(farms.values())


def reserve_farm_name(db, name, farm_id=None):
    # PostgreSQL lower() can be ASCII-only in the C locale. Serialize equal
    # Unicode names until commit, retaining the database's own unique index.
    folded = name.casefold()
    db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", ("farm-name:" + folded,))
    for row in db.execute("SELECT id, name FROM farms"):
        if row["id"] != farm_id and row["name"].strip().casefold() == folded:
            raise conflict("DUPLICATE_NAME", "Ферма с таким названием уже существует.")


@router.get("/farms", response_model=dto.Farms)
def list_farms():
    with connect(snapshot=True) as db:
        return items(farm_catalogs(db, "all"))


@router.post("/farms", status_code=201, response_model=dto.Farm, responses=error_responses(409))
def create_farm(body: FarmData):
    with connect() as db:
        reserve_farm_name(db, body.name)
        farm = db.execute("INSERT INTO farms (name) VALUES (%s) RETURNING id, name", (body.name,)).fetchone()
        db.execute("INSERT INTO simulation_state (farm_id, seed) VALUES (%s, %s)", (farm["id"], farm["id"]))
        db.execute("INSERT INTO resource_balances (farm_id) VALUES (%s)", (farm["id"],))
        return {**farm, "greenhouses": []}


@router.patch("/farms/{id}", response_model=dto.Farm, responses=error_responses(404, 409))
def rename_farm(id: RouteId, body: FarmData):
    with connect() as db:
        lock_state(db, id)
        reserve_farm_name(db, body.name, id)
        db.execute("UPDATE farms SET name = %s WHERE id = %s", (body.name, id))
        return farm_catalogs(db, id)[0]


@router.get("/farm", response_model=dto.Farm, responses=error_responses(404))
def farm(farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        return farm_catalogs(db, farm)[0]


@router.post("/greenhouses", status_code=201, response_model=dto.Greenhouse, responses=error_responses(404, 409))
def create_greenhouse(body: GreenhouseData, farm: FarmId | None = None):
    validate_layout(body)
    if any(zone.id is not None for zone in body.zones):
        raise invalid("У зон новой теплицы ещё нет идентификаторов.")
    with connect() as db:
        farm_id = lock_state(db, farm)["farm_id"]
        house = db.execute("""
            INSERT INTO greenhouses (farm_id, name, area_m2) VALUES (%s, %s, %s)
            RETURNING id, name, area_m2, layout_version
            """, (farm_id, body.name, body.area_m2)).fetchone()
        for zone in body.zones:
            insert_zone(db, house["id"], zone.name, zone.area_m2)
        return {**house, "zones": zones_for_houses(db, [house["id"]])}


@router.put("/greenhouses/{id}", response_model=dto.Greenhouse, responses=error_responses(404, 409))
def edit_greenhouse(id: RouteId, body: GreenhouseUpdate, farm: FarmId | None = None):
    validate_layout(body)
    proposed = [zone.id for zone in body.zones if zone.id is not None]
    proposed_ids = set(proposed)
    if len(proposed) != len(proposed_ids):
        raise invalid("Каждая существующая зона должна быть указана один раз.")
    with connect() as db:
        farm_id = lock_state(db, farm)["farm_id"]
        house = greenhouse(db, id, farm_id)
        if body.layout_version != house["layout_version"]:
            raise conflict("LAYOUT_CHANGED", "План уже изменился. Откройте редактор заново.")
        existing = {zone["id"]: zone["has_history"] for zone in zones_for_houses(db, [id])}
        if not proposed_ids <= existing.keys():
            raise invalid("Одна из зон не принадлежит этой теплице.")

        removed = existing.keys() - proposed_ids
        if any(existing[zone_id] for zone_id in removed):
            raise conflict("HISTORY_EXISTS", "Зону с посадками или историей нельзя убрать с плана.")
        if removed:
            db.execute("DELETE FROM zones WHERE id = ANY(%s)", (list(removed),))
        db.execute("SET CONSTRAINTS zones_greenhouse_id_name_key DEFERRED")
        for zone in body.zones:
            if zone.id is None:
                insert_zone(db, id, zone.name, zone.area_m2)
            else:
                db.execute("UPDATE zones SET name = %s, area_m2 = %s WHERE id = %s",
                           (zone.name, zone.area_m2, zone.id))
        house = db.execute("""
            UPDATE greenhouses SET name = %s, area_m2 = %s, layout_version = layout_version + 1 WHERE id = %s
            RETURNING id, name, area_m2, layout_version
            """, (body.name, body.area_m2, id)).fetchone()
        return {**house, "zones": zones_for_houses(db, [id])}


def used_area(db, house_id):
    return db.execute("SELECT coalesce(sum(area_m2), 0) AS area FROM zones WHERE greenhouse_id = %s",
                      (house_id,)).fetchone()["area"]


@router.post("/zones", status_code=201, response_model=dto.Zone, responses=error_responses(404, 409))
def create_zone(body: ZoneCreate, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        house = greenhouse(db, body.greenhouse_id, state["farm_id"])
        check_capacity(house["area_m2"], used_area(db, house["id"]) + body.area_m2)
        zone_id = insert_zone(db, house["id"], body.name, body.area_m2)
        bump_layout(db, house["id"])
        return zone_by_id(db, zone_id, state["farm_id"])


@router.patch("/zones/{id}", response_model=dto.Zone, responses=error_responses(404, 409))
def edit_zone(id: RouteId, body: ZoneUpdate, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        old = zone_by_id(db, id, state["farm_id"])
        house = greenhouse(db, old["greenhouse_id"], state["farm_id"])
        if body.area_m2 is not None:
            check_capacity(house["area_m2"], used_area(db, house["id"]) - old["area_m2"] + body.area_m2)
        update_fields(db, "zones", id, body.model_dump(exclude_unset=True))
        bump_layout(db, house["id"])
        return zone_by_id(db, id, state["farm_id"])


@router.delete("/zones/{id}", status_code=204, responses=error_responses(404, 409))
def delete_zone(id: RouteId, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        zone = zone_by_id(db, id, state["farm_id"])
        if has_history(db, id):
            raise conflict("HISTORY_EXISTS", "Зона содержит историю.")
        db.execute("DELETE FROM zones WHERE id = %s", (id,))
        bump_layout(db, zone["greenhouse_id"])
    return Response(status_code=204)


@router.get("/crops", response_model=dto.Crops)
def list_crops():
    with connect() as db:
        return items(db.execute("SELECT * FROM crops ORDER BY id").fetchall())


def maturity_date(simulated_at, growth_days):
    try:
        return simulated_at + timedelta(days=growth_days)
    except OverflowError:
        raise invalid("Срок роста выходит за допустимый диапазон дат.") from None


def validate_growth_days(db, growth_days):
    # The crop catalogue is shared. Validate against the latest known farm clock,
    # then check the selected farm again when the planting is actually created.
    latest = db.execute("SELECT max(simulated_at) AS at FROM simulation_state").fetchone()["at"]
    if latest is None:
        raise db_unavailable()
    maturity_date(latest, growth_days)


def check_thresholds(fields):
    if not (0 <= fields["moisture_min"] < fields["moisture_target"] < fields["moisture_max"] <= 100
            and fields["temp_min"] < fields["temp_target"] < fields["temp_max"]):
        raise invalid("Проверьте порядок порогов температуры и влажности.")


@router.post("/crops", status_code=201, response_model=dto.Crop, responses=error_responses(409))
def create_crop(body: CropData):
    fields = body.model_dump()
    check_thresholds(fields)
    with connect() as db:
        validate_growth_days(db, body.growth_days)
        return db.execute("""
            INSERT INTO crops (name, crop_type, growth_days, yield_kg_m2, moisture_min, moisture_target, moisture_max,
                               temp_min, temp_target, temp_max)
            VALUES (%(name)s, %(crop_type)s, %(growth_days)s, %(yield_kg_m2)s, %(moisture_min)s, %(moisture_target)s,
                    %(moisture_max)s, %(temp_min)s, %(temp_target)s, %(temp_max)s) RETURNING *
            """, fields).fetchone()


@router.patch("/crops/{id}", response_model=dto.Crop, responses=error_responses(404, 409))
def edit_crop(id: RouteId, body: CropUpdate):
    with connect() as db:
        crop = db.execute("SELECT * FROM crops WHERE id = %s FOR UPDATE", (id,)).fetchone()
        if crop is None:
            raise missing()
        if body.growth_days is not None:
            validate_growth_days(db, body.growth_days)
        fields = body.model_dump(exclude_unset=True)
        check_thresholds({**crop, **fields})
        return update_fields(db, "crops", id, fields)


@router.delete("/crops/{id}", status_code=204, responses=error_responses(404, 409))
def delete_crop(id: RouteId):
    with connect() as db:
        if db.execute("DELETE FROM crops WHERE id = %s RETURNING id", (id,)).fetchone() is None:
            raise missing()
    return Response(status_code=204)
