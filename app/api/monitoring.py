from datetime import timedelta

from fastapi import APIRouter

from app import responses as dto
from app.db import connect, items
from app.errors import ApiError, db_unavailable, error_responses, missing
from app.schemas import Period, RouteId, SensorKind

router = APIRouter()

ZONE_FIELDS = "id, greenhouse_id, name, area_m2, active_planting_id"
EQUIPMENT_FIELDS = "id, zone_id, kind, mode, is_on, manual_requested, power_kw, flow_l_min"
PLANTING = "SELECT p.*, c.name AS crop_name FROM plantings p JOIN crops c ON c.id = p.crop_id"
RESOURCES = """SELECT b.water_l, f.water_price_per_l, f.energy_price_per_kwh
               FROM resource_balances b JOIN farms f ON f.id = b.farm_id
               JOIN simulation_state ss ON ss.farm_id = f.id"""


def simulation(db):
    state = db.execute("""
        SELECT simulated_at, mode, pending_step, tick_no, heartbeat_at,
               coalesce(heartbeat_at >= clock_timestamp() - interval '10 seconds', false) AS worker_alive
        FROM simulation_state
        """).fetchone()
    if state is None:
        raise db_unavailable()
    return state


def resource_state(db):
    row = db.execute(RESOURCES).fetchone()
    if row is None:
        raise db_unavailable()
    return row


def is_stale(sensor, simulated_at):
    # Both the UI and manual ON use model time, not the worker's wall clock.
    return (sensor is None or sensor["status"] != "ONLINE" or sensor["measured_at"] is None
            or sensor["measured_at"] < simulated_at - timedelta(minutes=10))


def zone_overviews(db, simulated_at, zone_id=None):
    """Batch by relation: neither one query per zone nor a sensors × equipment join."""
    params = {"zone_id": zone_id}
    rows = db.execute(f"""
        SELECT {ZONE_FIELDS}, greenhouse_name, scenario
        FROM v_zone_overview WHERE %(zone_id)s::bigint IS NULL OR id = %(zone_id)s ORDER BY id
        """, params)
    zones = {
        row["id"]: {**row, "planting": None, "sensors": [], "equipment": [], "active_alert_count": 0}
        for row in rows
    }
    if zone_id is not None and not zones:
        raise missing()
    ids = list(zones)
    for planting in db.execute(
        f"{PLANTING} WHERE p.status = 'ACTIVE' AND p.zone_id = ANY(%s)", (ids,)
    ):
        zones[planting["zone_id"]]["planting"] = planting
    for sensor in db.execute("""
        SELECT id, zone_id, kind, status, value, measured_at
        FROM v_latest_readings WHERE zone_id = ANY(%s) ORDER BY id
        """, (ids,)):
        sensor["is_stale"] = is_stale(sensor, simulated_at)
        zones[sensor.pop("zone_id")]["sensors"].append(sensor)
    for device in db.execute(
        f"SELECT {EQUIPMENT_FIELDS} FROM v_equipment WHERE zone_id = ANY(%s) ORDER BY id", (ids,)
    ):
        zones[device["zone_id"]]["equipment"].append(device)

    # The dashboard also counts farm-wide alerts (zone_id IS NULL).
    total = 0
    for group in db.execute("""
        SELECT zone_id, count(*) AS active FROM alerts
        WHERE status <> 'RESOLVED' AND (%(zone_id)s::bigint IS NULL OR zone_id = %(zone_id)s)
        GROUP BY zone_id
        """, params):
        total += group["active"]
        if group["zone_id"] is not None:
            zones[group["zone_id"]]["active_alert_count"] = group["active"]
    return list(zones.values()), total


@router.get("/dashboard", response_model=dto.Dashboard)
def dashboard():
    with connect(snapshot=True) as db:
        state = simulation(db)
        zones, total = zone_overviews(db, state["simulated_at"])
        return {
            "simulation": state,
            "resources": resource_state(db),
            "zones": zones,
            "active_alert_count": total,
        }


@router.get("/zones/{id}", response_model=dto.ZoneOverview, responses=error_responses(404))
def zone_overview(id: RouteId):
    with connect(snapshot=True) as db:
        zones, _ = zone_overviews(db, simulation(db)["simulated_at"], id)
        return zones[0]


@router.get("/zones/{id}/readings", response_model=dto.Readings, responses=error_responses(404))
def zone_readings(id: RouteId, period: Period, kind: SensorKind | None = None):
    with connect(snapshot=True) as db:
        if not db.execute("SELECT id FROM zones WHERE id = %s", (id,)).fetchone():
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


@router.get("/simulation", response_model=dto.SimState)
def simulation_status():
    with connect() as db:
        return simulation(db)
