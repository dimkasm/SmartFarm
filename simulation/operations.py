from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

import psycopg

from simulation.model import STEP_MINUTES


def open_run(db, equipment, planting_id, at, reason):
    # Two independent foreign keys do not guarantee that the planting is in this zone.
    run = db.execute("""
        INSERT INTO equipment_runs (equipment_id, planting_id, mode, started_at, start_reason)
        SELECT e.id, p.id, e.mode, %s, %s
        FROM equipment e JOIN plantings p ON p.zone_id = e.zone_id
        WHERE e.id = %s AND e.mode = %s AND p.id = %s AND p.status = 'ACTIVE'
        RETURNING id
        """, (at, reason, equipment["id"], equipment["mode"], planting_id)).fetchone()
    if run is None:
        raise psycopg.IntegrityError("Equipment has no matching active planting or mode")
    return run["id"]


def close_run(db, run_id, at, reason):
    if run_id is not None:
        db.execute("UPDATE equipment_runs SET ended_at = %s, end_reason = %s WHERE id = %s AND ended_at IS NULL",
                   (at, reason, run_id))


def clear_request(db, equipment):
    if equipment["manual_requested"]:
        db.execute("UPDATE equipment SET manual_requested = false WHERE id = %s", (equipment["id"],))


def use_resources(db, state, equipment, run_id, tick_no):
    farm_id, at = state["farm_id"], state["simulated_at"]
    prefix = f"{farm_id}:{tick_no}:{run_id}"
    actual_water = Decimal(0)
    minutes = Decimal(STEP_MINUTES)

    if equipment["kind"] == "PUMP":
        flow = equipment["flow_l_min"]
        actual_water = db.execute("SELECT consume_water(%s, %s, %s, %s, %s) AS amount",
                                  (farm_id, run_id, flow * minutes, f"{prefix}:WATER_L", at)).fetchone()["amount"]
        if not 0 <= actual_water <= flow * minutes:
            raise psycopg.IntegrityError("Water movement exceeds the requested interval")
        minutes = actual_water / flow
        # A repeating duration rounded before multiplication can move an exact half down.
        energy = equipment["power_kw"] * actual_water / (flow * 60)
    else:
        energy = equipment["power_kw"] * minutes / 60

    energy = energy.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
    if energy > 0:
        # The state lock serializes writers. Skip only an exact retry before the
        # ledger trigger; a different payload must still violate the unique key.
        db.execute("""
            INSERT INTO resource_movements (farm_id, run_id, kind, direction, quantity, unit_price, occurred_at, operation_key)
            SELECT id, %(run)s, 'ENERGY_KWH', 'USE', %(energy)s, energy_price_per_kwh, %(at)s, %(key)s
            FROM farms WHERE id = %(farm)s AND NOT EXISTS (
                SELECT FROM resource_movements WHERE operation_key = %(key)s
                AND farm_id = %(farm)s AND run_id = %(run)s AND kind = 'ENERGY_KWH'
                AND direction = 'USE' AND quantity = %(energy)s AND occurred_at = %(at)s
                AND unit_price = farms.energy_price_per_kwh
            )
            """, {"farm": farm_id, "run": run_id, "energy": energy, "at": at, "key": f"{prefix}:ENERGY_KWH"})
    return actual_water, timedelta(microseconds=round(minutes * 60_000_000))


def water_balance(db, farm_id):
    row = db.execute("SELECT water_l FROM resource_balances WHERE farm_id = %s", (farm_id,)).fetchone()
    if row is None:
        raise psycopg.OperationalError("Missing water balance")
    return row["water_l"]
