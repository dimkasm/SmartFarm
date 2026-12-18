from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal

from app.db import connect
from app.errors import missing


@dataclass(frozen=True)
class Snapshot:
    farm_id: int
    name: str
    simulated_at: datetime | None
    water_l: Decimal | None
    last_activity: datetime | None
    zones: list[dict]
    alerts: list[dict]
    temperature: dict[int, dict] = field(default_factory=dict)


def load_snapshot(farm_id: int, *, include_temperature: bool = False) -> Snapshot:
    with connect(snapshot=True) as db:
        farm = db.execute("""
            SELECT f.name, s.simulated_at, b.water_l
            FROM farms f LEFT JOIN simulation_state s ON s.farm_id = f.id
            LEFT JOIN resource_balances b ON b.farm_id = f.id
            WHERE f.id = %s
            """, (farm_id,)).fetchone()
        if farm is None:
            raise missing()
        zones = db.execute("""
            SELECT z.id, z.name, g.name AS greenhouse, p.id AS planting_id, p.planted_at, p.moisture_min,
                   s.id AS sensor_id, s.status AS sensor_status, r.id AS reading_id, r.value, r.measured_at,
                   irrigation.id AS run_id, irrigation.started_at
            FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
            LEFT JOIN plantings p ON p.zone_id = z.id AND p.status = 'ACTIVE'
            LEFT JOIN sensors s ON s.zone_id = z.id AND s.kind = 'MOISTURE'
            LEFT JOIN LATERAL (
                SELECT id, value, measured_at FROM sensor_readings
                WHERE sensor_id = s.id ORDER BY measured_at DESC LIMIT 1
            ) r ON true
            LEFT JOIN equipment e ON e.zone_id = z.id AND e.kind = 'PUMP'
            LEFT JOIN LATERAL (
                SELECT id, started_at FROM equipment_runs
                WHERE equipment_id = e.id AND (%(clock)s::timestamptz IS NULL OR started_at <= %(clock)s)
                ORDER BY started_at DESC, id DESC LIMIT 1
            ) irrigation ON true
            WHERE g.farm_id = %(farm_id)s ORDER BY g.id, z.id
            """, {"farm_id": farm_id, "clock": farm["simulated_at"]}).fetchall()
        alerts = db.execute("""
            SELECT a.id, a.zone_id, a.code, a.status, a.opened_at
            FROM alerts a LEFT JOIN zones z ON z.id = a.zone_id
            LEFT JOIN greenhouses g ON g.id = z.greenhouse_id
            WHERE a.farm_id = %s AND a.status <> 'RESOLVED'
            AND (a.zone_id IS NULL OR g.farm_id = a.farm_id)
            """, (farm_id,)).fetchall()
        last_activity = None
        if farm["simulated_at"] is None:
            last_activity = db.execute("""
                SELECT greatest(
                    (SELECT max(occurred_at) FROM resource_movements WHERE farm_id = %s),
                    (SELECT max(coalesce(resolved_at, acknowledged_at, opened_at)) FROM alerts WHERE farm_id = %s)
                ) AS last_activity
                """, (farm_id, farm_id)).fetchone()["last_activity"]
        temperature = {}
        if include_temperature:
            readings = db.execute("""
                SELECT s.zone_id, s.status, r.id AS reading_id, r.value, r.measured_at
                FROM sensors s JOIN zones z ON z.id = s.zone_id JOIN greenhouses g ON g.id = z.greenhouse_id
                LEFT JOIN LATERAL (
                    SELECT id, value, measured_at FROM sensor_readings WHERE sensor_id = s.id
                    ORDER BY measured_at DESC LIMIT 1
                ) r ON true
                WHERE g.farm_id = %s AND s.kind = 'TEMP'
                """, (farm_id,))
            temperature = {row["zone_id"]: row for row in readings}
        return Snapshot(farm_id, farm["name"], farm["simulated_at"], farm["water_l"],
                        last_activity, zones, alerts, temperature)
