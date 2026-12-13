from datetime import timedelta
from decimal import Decimal

from simulation.model import STEP_MINUTES


def open_run(db, equipment, planting_id, at, reason):
    return db.execute("""
        INSERT INTO equipment_runs (equipment_id, planting_id, mode, started_at, start_reason)
        VALUES (%s, %s, %s, %s, %s) RETURNING id
        """, (equipment["id"], planting_id, equipment["mode"], at, reason)).fetchone()["id"]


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
        minutes = actual_water / flow

    energy = (equipment["power_kw"] * minutes / 60).quantize(Decimal("0.0001"))
    if energy > 0:
        db.execute("""
            INSERT INTO resource_movements (farm_id, run_id, kind, direction, quantity, unit_price, occurred_at, operation_key)
            SELECT id, %s, 'ENERGY_KWH', 'USE', %s, energy_price_per_kwh, %s, %s FROM farms WHERE id = %s
            """, (run_id, energy, at, f"{prefix}:ENERGY_KWH", farm_id))
    return actual_water, timedelta(minutes=float(minutes))


def water_balance(db, farm_id):
    return db.execute("SELECT water_l FROM resource_balances WHERE farm_id = %s", (farm_id,)).fetchone()["water_l"]
