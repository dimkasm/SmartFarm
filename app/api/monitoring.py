from datetime import timedelta

from fastapi import APIRouter

from app import responses as dto
from app.db import connect, items, resolve_farm
from app.errors import ApiError, db_unavailable, error_responses, missing
from app.schemas import FarmId, FarmView, Period, RouteId, SensorKind

router = APIRouter()

# The view joins zone_state with an INNER JOIN. Preserve the underlying zones:
# otherwise an incomplete state can make an occupied area disappear from a plan.
ZONE_SOURCE = """FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
                 LEFT JOIN v_zone_overview v ON v.id = z.id"""
ZONE_FIELDS = "v.id, v.greenhouse_id, v.name, v.area_m2, v.active_planting_id"
SIM_FIELDS = """simulated_at, mode, pending_step, tick_no, heartbeat_at,
    coalesce(heartbeat_at >= clock_timestamp() - interval '10 seconds', false) AS worker_alive"""
EQUIPMENT_FIELDS = "id, zone_id, kind, mode, is_on, manual_requested, power_kw, flow_l_min"
PLANTING = """SELECT p.*, c.name AS crop_name FROM plantings p JOIN crops c ON c.id = p.crop_id
              JOIN zones z ON z.id = p.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id"""
RESOURCES = """SELECT b.water_l, f.water_price_per_l, f.energy_price_per_kwh
               FROM resource_balances b JOIN farms f ON f.id = b.farm_id"""


def read_simulations(db, farm):
    """Load each selected clock once. A missing clock must not hide a farm."""
    rows = db.execute(f"""
        SELECT f.id AS farm_id, {SIM_FIELDS}
        FROM farms f LEFT JOIN simulation_state ss ON ss.farm_id = f.id
        WHERE %s OR f.id = coalesce(%s::bigint, (SELECT min(id) FROM farms))
        ORDER BY f.id
        """, (farm == "all", None if farm == "all" else farm))
    states = {}
    for row in rows:
        if row["simulated_at"] is None:
            raise db_unavailable()
        farm_id = row.pop("farm_id")
        states[farm_id] = row
    if not states:
        raise missing() if farm not in (None, "all") else db_unavailable()
    return states


def simulation(db, farm_id):
    return next(iter(read_simulations(db, farm_id).values()))


def resource_state(db, farm_id):
    row = db.execute(f"{RESOURCES} WHERE b.farm_id = %s", (farm_id,)).fetchone()
    if row is None:
        raise db_unavailable()
    return row


def is_stale(sensor, simulated_at):
    # Manual ON and the overview must use the same farm's model time.
    return (sensor is None or sensor["status"] != "ONLINE" or sensor["measured_at"] is None
            or not simulated_at - timedelta(minutes=10) <= sensor["measured_at"] <= simulated_at)


def zone_overviews(db, states, zone_id=None):
    """Batch relations without multiplying sensors by equipment or crossing farms."""
    params = {"farm_ids": list(states), "zone_id": zone_id}
    rows = db.execute(f"""
        SELECT v.* {ZONE_SOURCE} WHERE g.farm_id = ANY(%(farm_ids)s)
        AND (%(zone_id)s::bigint IS NULL OR z.id = %(zone_id)s) ORDER BY z.id
        """, params)
    zones = {}
    for row in rows:
        if row["id"] is None:
            raise db_unavailable()
        zones[row["id"]] = {**row, "planting": None, "sensors": [], "equipment": [], "active_alert_count": 0}
    if zone_id is not None and not zones:
        raise missing()
    ids = list(zones)
    if ids:
        for planting in db.execute(f"{PLANTING} WHERE p.status = 'ACTIVE' AND p.zone_id = ANY(%s)", (ids,)):
            zones[planting["zone_id"]]["planting"] = planting
        for sensor in db.execute("""
            SELECT id, zone_id, kind, status, value, measured_at
            FROM v_latest_readings WHERE zone_id = ANY(%s) ORDER BY id
            """, (ids,)):
            zone = zones[sensor.pop("zone_id")]
            sensor["is_stale"] = is_stale(sensor, states[zone["farm_id"]]["simulated_at"])
            zone["sensors"].append(sensor)
        for device in db.execute(
            f"SELECT {EQUIPMENT_FIELDS} FROM v_equipment WHERE zone_id = ANY(%s) ORDER BY id", (ids,)
        ):
            zones[device["zone_id"]]["equipment"].append(device)

    # Count farm-wide events once; they do not belong to an individual zone.
    per_farm = {farm_id: {"WARNING": 0, "CRITICAL": 0} for farm_id in states}
    for group in db.execute("""
        SELECT farm_id, zone_id, severity, count(*) AS active FROM alerts
        WHERE farm_id = ANY(%(farm_ids)s) AND status <> 'RESOLVED'
        AND (%(zone_id)s::bigint IS NULL OR zone_id = %(zone_id)s)
        GROUP BY farm_id, zone_id, severity
        """, params):
        if group["zone_id"] is not None:
            zone = zones.get(group["zone_id"])
            if zone is None or zone["farm_id"] != group["farm_id"]:
                raise db_unavailable()
            zone["active_alert_count"] += group["active"]
        per_farm[group["farm_id"]][group["severity"]] += group["active"]
    for zone in zones.values():
        del zone["farm_id"]  # Keep the existing ZoneOverview wire format.
    return list(zones.values()), per_farm


@router.get("/dashboard", response_model=dto.Dashboard | dto.AllFarmsDashboard, responses=error_responses(404))
def dashboard(farm: FarmView = None):
    with connect(snapshot=True) as db:
        states = read_simulations(db, farm)
        zones, per_farm = zone_overviews(db, states)
        result = {"zones": zones, "active_alert_count": sum(sum(counts.values()) for counts in per_farm.values())}
        if farm != "all":
            farm_id, state = next(iter(states.items()))
            return {**result, "simulation": state, "resources": resource_state(db, farm_id)}
        return {
            **result, "simulation": None, "resources": None,
            "farm_simulations": states, "farm_alert_counts": per_farm,
        }


@router.get("/zones/{id}", response_model=dto.ZoneOverview, responses=error_responses(404))
def zone_overview(id: RouteId, farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        zones, _ = zone_overviews(db, read_simulations(db, farm), id)
        return zones[0]


@router.get("/zones/{id}/readings", response_model=dto.Readings, responses=error_responses(404))
def zone_readings(id: RouteId, period: Period, kind: SensorKind | None = None, farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        farm_id = resolve_farm(db, farm)
        if not db.execute("SELECT id FROM v_zone_overview WHERE id = %s AND farm_id = %s", (id, farm_id)).fetchone():
            raise missing()
        readings = db.execute("""
            SELECT r.sensor_id, s.kind, r.measured_at, r.value
            FROM sensor_readings r JOIN sensors s ON s.id = r.sensor_id
            WHERE s.zone_id = %s AND r.measured_at >= %s AND r.measured_at < %s
            AND (%s::text IS NULL OR s.kind = %s)
            ORDER BY r.measured_at, r.sensor_id LIMIT 10001
            """, (id, *period, kind, kind)).fetchall()
        if len(readings) > 10000:
            raise ApiError(422, "RANGE_TOO_LARGE", "Выберите период с количеством измерений до 10 000.")
        return items(readings)


@router.get("/simulation", response_model=dto.SimState, responses=error_responses(404))
def simulation_status(farm: FarmId | None = None):
    with connect() as db:
        return simulation(db, farm)
