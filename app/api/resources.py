from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from psycopg.errors import ForeignKeyViolation

from app import responses as dto
from app.api.monitoring import resource_state, simulation
from app.db import connect, items, lock_state, resolve_farm
from app.errors import conflict, db_unavailable, error_responses, missing
from app.schemas import FarmId, FarmView, Input, Limit, Offset, Period, RefillRequest, ResourceKind, RouteId, ZoneFilter

router = APIRouter()
REPORTS = Path(__file__).resolve().parents[2] / "sql/reports"
ZONE_REPORT = (REPORTS / "analytics.sql").read_text(encoding="utf-8")
PLANTING_REPORT = (REPORTS / "plantings.sql").read_text(encoding="utf-8")

MOVEMENT_SOURCE = """
    FROM resource_movements m LEFT JOIN equipment_runs r ON r.id = m.run_id
    LEFT JOIN equipment e ON e.id = r.equipment_id
    WHERE m.farm_id = %(farm_id)s AND m.occurred_at >= %(start)s AND m.occurred_at < %(end)s
    AND (%(kind)s::text IS NULL OR m.kind = %(kind)s)
"""
ALERT_FILTER = """
    FROM alerts WHERE (%(farm_id)s::bigint IS NULL OR farm_id = %(farm_id)s)
    AND (NOT %(active)s OR status <> 'RESOLVED')
    AND (NOT %(farm_only)s OR zone_id IS NULL)
    AND (%(zone_id)s::bigint IS NULL OR zone_id = %(zone_id)s)
    AND (%(severity)s::text IS NULL OR severity = %(severity)s)
"""
AlertZone = Annotated[int, Query(gt=0, le=2**63 - 1)] | Literal["farm"] | None


@router.get("/resources", response_model=dto.Resources, responses=error_responses(404))
def resources(farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        return resource_state(db, resolve_farm(db, farm))


@router.get("/resources/movements", response_model=dto.Movements, responses=error_responses(404))
def movements(period: Period, kind: ResourceKind | None = None, limit: Limit = 100, offset: Offset = 0,
              farm: FarmId | None = None):
    params = {"start": period[0], "end": period[1], "kind": kind, "limit": limit, "offset": offset}
    with connect(snapshot=True) as db:
        params["farm_id"] = resolve_farm(db, farm)
        total = db.execute(f"SELECT count(*) {MOVEMENT_SOURCE}", params).fetchone()["count"]
        rows = db.execute(f"""
            SELECT m.id, m.kind, m.direction, m.quantity, m.unit_price, m.occurred_at, m.run_id,
                   e.zone_id, m.operation_key {MOVEMENT_SOURCE}
            ORDER BY m.occurred_at DESC, m.id DESC LIMIT %(limit)s OFFSET %(offset)s
            """, params).fetchall()
        return {"items": rows, "total": total}


@router.post("/resources/water/refill", response_model=dto.Refill, responses=error_responses(404, 409))
def refill(body: RefillRequest, farm: FarmId | None = None):
    with connect() as db:
        return refill_locked(db, lock_state(db, farm), body)


def refill_locked(db, state, body):
    key = str(body.operation_key)
    try:
        db.execute("CALL refill_water(%s, %s, %s, %s)",
                   (state["farm_id"], body.quantity_l, key, state["simulated_at"]))
    except ForeignKeyViolation:
        # The routine requires an initialized balance for this farm.
        raise db_unavailable() from None
    result = db.execute("""
        SELECT b.water_l, m.id AS movement_id, m.quantity AS quantity_l
        FROM resource_movements m JOIN resource_balances b ON b.farm_id = m.farm_id
        WHERE m.farm_id = %s AND m.operation_key = %s
        """, (state["farm_id"], key)).fetchone()
    if result is None:  # Retry skips the insert trigger that validates the balance.
        raise db_unavailable()
    return result


@router.get("/alerts", response_model=dto.Alerts, responses=error_responses(404))
def alerts(active_only: bool = True, limit: Limit = 100, offset: Offset = 0,
           zone_id: AlertZone = None, severity: Literal["WARNING", "CRITICAL"] | None = None,
           farm: FarmView = None):
    params = {"active": active_only, "limit": limit, "offset": offset,
              "zone_id": zone_id if isinstance(zone_id, int) else None,
              "farm_only": zone_id == "farm", "severity": severity}
    with connect(snapshot=True) as db:
        params["farm_id"] = None if farm == "all" else resolve_farm(db, farm)
        total = db.execute(f"SELECT count(*) {ALERT_FILTER}", params).fetchone()["count"]
        rows = db.execute(f"""
            SELECT * {ALERT_FILTER} ORDER BY opened_at DESC, id DESC
            LIMIT %(limit)s OFFSET %(offset)s
            """, params).fetchall()
        return {"items": rows, "total": total}


@router.post("/alerts/{id}/ack", response_model=dto.Alert, responses=error_responses(404, 409))
def acknowledge(id: RouteId, body: Input, farm: FarmId | None = None):
    with connect() as db:
        return acknowledge_locked(db, lock_state(db, farm), id)


def read_alert(db, farm_id, alert_id):
    row = db.execute("SELECT * FROM alerts WHERE id = %s AND farm_id = %s", (alert_id, farm_id)).fetchone()
    if row is None:
        raise missing()
    return row


def acknowledge_locked(db, state, alert_id):
    row = read_alert(db, state["farm_id"], alert_id)
    if row["status"] == "RESOLVED":
        raise conflict("INVALID_STATE", "Это событие уже закрыто.")
    if row["status"] == "ACKNOWLEDGED":
        return row
    return db.execute("""
        UPDATE alerts SET status = 'ACKNOWLEDGED', acknowledged_at = %s WHERE id = %s RETURNING *
        """, (state["simulated_at"], alert_id)).fetchone()


@router.get("/reports/zones", response_model=dto.ZoneReportPage, responses=error_responses(404))
def zone_report(period: Period, zone_id: ZoneFilter = None, farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        farm_id = resolve_farm(db, farm)
        simulation(db, farm_id)  # A missing model clock would silently zero the runtime join.
        rows = db.execute(ZONE_REPORT, {
            "start": period[0], "end": period[1], "zone_id": zone_id, "farm_id": farm_id,
        }).fetchall()
    *zones, totals = rows
    del totals["zone_id"], totals["zone_name"]
    return {"from": period[0], "to": period[1], "items": zones, "totals": totals}


@router.get("/reports/plantings", response_model=dto.PlantingReports, responses=error_responses(404))
def planting_report(period: Period, zone_id: ZoneFilter = None, farm: FarmId | None = None):
    with connect(snapshot=True) as db:
        return items(db.execute(
            PLANTING_REPORT, {"start": period[0], "end": period[1], "zone_id": zone_id, "farm_id": resolve_farm(db, farm)},
        ).fetchall())
