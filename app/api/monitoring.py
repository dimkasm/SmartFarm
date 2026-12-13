from fastapi import APIRouter

from app.db import connect, items, resolve_farm
from app.errors import ApiError, missing
from app.schemas import FarmId, FarmView, Period, RouteId, SensorKind

router = APIRouter()

ZONE_FIELDS = "id, greenhouse_id, name, area_m2, active_planting_id"
SIM_FIELDS = """simulated_at, mode, pending_step, tick_no, heartbeat_at,
    coalesce(heartbeat_at >= clock_timestamp() - interval '10 seconds', false) AS worker_alive"""
EQUIPMENT_FIELDS = "id, zone_id, kind, mode, is_on, manual_requested, power_kw, flow_l_min"
PLANTING = """SELECT p.*, c.name AS crop_name FROM plantings p JOIN crops c ON c.id = p.crop_id
              JOIN zones z ON z.id = p.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id"""
RESOURCES = """SELECT b.water_l, f.water_price_per_l, f.energy_price_per_kwh
               FROM resource_balances b JOIN farms f ON f.id = b.farm_id"""


def simulation(db, farm_id):
    return db.execute(f"SELECT {SIM_FIELDS} FROM simulation_state WHERE farm_id = %s", (farm_id,)).fetchone()


def overview(db, zone):
    row = {key: value for key, value in zone.items() if key != "farm_id"}
    zone_id = row["id"]
    row["planting"] = db.execute(f"{PLANTING} WHERE p.id = %s", (row["active_planting_id"],)).fetchone()
    row["sensors"] = db.execute("""
        SELECT s.id, s.kind, s.status, s.value, s.measured_at,
               (s.status = 'OFFLINE' OR s.measured_at IS NULL
                OR s.measured_at < ss.simulated_at - interval '10 minutes') AS is_stale
        FROM v_latest_readings s JOIN simulation_state ss ON ss.farm_id = %s WHERE s.zone_id = %s
        ORDER BY s.id
        """, (zone["farm_id"], zone_id)).fetchall()
    row["equipment"] = db.execute(
        f"SELECT {EQUIPMENT_FIELDS} FROM v_equipment WHERE zone_id = %s ORDER BY id", (zone_id,)
    ).fetchall()
    row["active_alert_count"] = db.execute(
        "SELECT count(*) FROM alerts WHERE farm_id = %s AND zone_id = %s AND status <> 'RESOLVED'",
        (zone["farm_id"], zone_id),
    ).fetchone()["count"]
    return row


@router.get("/dashboard")
def dashboard(farm: FarmView = None):
    with connect(snapshot=True) as db:
        farm_id = None if farm == "all" else resolve_farm(db, farm)
        zones = db.execute("""
            SELECT * FROM v_zone_overview WHERE (%s::bigint IS NULL OR farm_id = %s) ORDER BY id
            """, (farm_id, farm_id))
        counts = db.execute("""
            SELECT farm_id, severity, count(*) FROM alerts
            WHERE (%s::bigint IS NULL OR farm_id = %s) AND status <> 'RESOLVED'
            GROUP BY farm_id, severity
            """, (farm_id, farm_id)).fetchall()
        result = {
            "zones": [overview(db, row) for row in zones],
            "active_alert_count": sum(row["count"] for row in counts),
        }
        if farm_id is not None:
            return {
                **result, "simulation": simulation(db, farm_id),
                "resources": db.execute(f"{RESOURCES} WHERE b.farm_id = %s", (farm_id,)).fetchone(),
            }
        states = {row["farm_id"]: {k: v for k, v in row.items() if k != "farm_id"}
                  for row in db.execute(f"SELECT farm_id, {SIM_FIELDS} FROM simulation_state")}
        per_farm = {row_id: {"WARNING": 0, "CRITICAL": 0} for row_id in states}
        for row in counts:
            per_farm[row["farm_id"]][row["severity"]] = row["count"]
        return {
            **result, "simulation": None, "resources": None,
            "farm_simulations": states, "farm_alert_counts": per_farm,
        }


@router.get("/zones/{id}")
def zone_overview(id: RouteId, farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        farm_id = resolve_farm(db, farm)
        zone = db.execute("SELECT * FROM v_zone_overview WHERE id = %s AND farm_id = %s", (id, farm_id)).fetchone()
        if zone is None:
            raise missing()
        return overview(db, zone)


@router.get("/zones/{id}/readings")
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


@router.get("/simulation")
def simulation_status(farm: FarmId | None = None):
    with connect() as db:
        return simulation(db, resolve_farm(db, farm))
