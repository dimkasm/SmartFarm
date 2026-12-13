from datetime import timedelta

from app.db import lock_state
from simulation.alerts import reconcile
from simulation.model import STEP_MINUTES, apply_scenario, step_zone, zone_rng
from simulation.operations import clear_request, close_run, open_run, use_resources, water_balance
from simulation.rules import as_decimal, safety_reason, should_run, target_reached


def update_zone(db, state, zone, tick_no, end):
    """Apply one interval and return the pump still running at its end, if any."""
    zone_id, farm_id, start = zone["zone_id"], state["farm_id"], state["simulated_at"]
    planting = db.execute("SELECT * FROM plantings WHERE zone_id = %s AND status = 'ACTIVE'", (zone_id,)).fetchone()
    scenario = zone["scenario"]
    temperature, moisture = apply_scenario(
        float(zone["temperature_c"]), float(zone["moisture_pct"]), scenario, zone["scenario_applied"], planting,
    )
    # Status is the result of the previous interval. A sensor can recover now,
    # but a missing sensor must never be replaced by the hidden physical state.
    rows = db.execute("SELECT id, kind, status FROM sensors WHERE zone_id = %s", (zone_id,))
    sensors = {r["kind"]: r for r in rows}
    moisture_online = "MOISTURE" in sensors and scenario != "SENSOR_OFFLINE"
    temp_online = "TEMP" in sensors
    total_water = 0
    fan_running = False
    running = []

    for equipment in db.execute("SELECT * FROM v_equipment WHERE zone_id = %s ORDER BY id", (zone_id,)):
        pump = equipment["kind"] == "PUMP"
        value = moisture if pump else temperature
        water = water_balance(db, farm_id) if pump else 0
        safety = safety_reason(equipment, planting, moisture_online if pump else temp_online, water)
        run_id = equipment["run_id"]
        if safety or not should_run(equipment, value, planting):
            close_run(db, run_id, start, safety or "CONTROL_OFF")
            if safety:
                clear_request(db, equipment)
            continue
        if run_id is None:
            run_id = open_run(db, equipment, planting["id"], start, equipment["mode"])
        actual_water, duration = use_resources(db, state, equipment, run_id, tick_no)
        if pump:
            total_water += float(actual_water)
            if water_balance(db, farm_id) == 0:
                close_run(db, run_id, start + duration, "WATER_EMPTY")
                clear_request(db, equipment)
                continue
        else:
            fan_running = True
        running.append((equipment, run_id))

    rng = zone_rng(state["seed"], tick_no, zone_id)
    temperature, moisture = step_zone(temperature, moisture, total_water, fan_running, scenario, start, rng)
    db.execute("""
        UPDATE zone_state SET temperature_c = %s, moisture_pct = %s, scenario_applied = scenario WHERE zone_id = %s
        """, (temperature, moisture, zone_id))

    for kind, value, online in (("TEMP", temperature, temp_online), ("MOISTURE", moisture, moisture_online)):
        sensor = sensors.get(kind)
        status = "ONLINE" if online else "OFFLINE"
        if sensor is not None and status != sensor["status"]:
            db.execute("UPDATE sensors SET status = %s WHERE id = %s", (status, sensor["id"]))
        if online:
            db.execute("INSERT INTO sensor_readings (sensor_id, planting_id, measured_at, value) VALUES (%s, %s, %s, %s)",
                       (sensor["id"], planting["id"] if planting else None, end, value))
        reconcile(db, farm_id, zone_id, f"SENSOR_OFFLINE_{kind}", not online, end, "CRITICAL")

    open_pump = None
    for equipment, run_id in running:
        value = moisture if equipment["kind"] == "PUMP" else temperature
        if equipment["mode"] == "AUTO" and target_reached(equipment["kind"], value, planting):
            close_run(db, run_id, end, "TARGET_REACHED")
        elif equipment["kind"] == "PUMP":
            open_pump = (equipment, run_id)

    if planting is None or moisture_online:
        low = planting is not None and as_decimal(moisture) < planting["moisture_min"]
        reconcile(db, farm_id, zone_id, "LOW_MOISTURE", low, end)
    if planting is None or temp_online:
        high = planting is not None and as_decimal(temperature) > planting["temp_max"]
        reconcile(db, farm_id, zone_id, "HIGH_TEMP", high, end)
    return open_pump


def tick(db):
    state = lock_state(db)
    if state is None:
        raise RuntimeError("Missing simulation state")
    if state["mode"] == "PAUSED" and not state["pending_step"]:
        db.execute("UPDATE simulation_state SET heartbeat_at = clock_timestamp() WHERE farm_id = %s", (state["farm_id"],))
        return False
    end = state["simulated_at"] + timedelta(minutes=STEP_MINUTES)
    tick_no = state["tick_no"] + 1
    open_pumps = []
    for zone in db.execute("""
        SELECT s.* FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
        LEFT JOIN zone_state s ON s.zone_id = z.id WHERE g.farm_id = %s ORDER BY z.id
        """, (state["farm_id"],)):
        if zone["zone_id"] is None:
            raise RuntimeError("Missing zone state")
        pump = update_zone(db, state, zone, tick_no, end)
        if pump is not None:
            open_pumps.append(pump)
    empty = water_balance(db, state["farm_id"]) == 0
    if empty:
        # A later zone exhausted the shared tank. Earlier pumps got a full
        # interval; the partial run was already closed at its exact end.
        for equipment, run_id in open_pumps:
            close_run(db, run_id, end, "WATER_EMPTY")
            clear_request(db, equipment)
    reconcile(db, state["farm_id"], None, "WATER_EMPTY", empty, end, "CRITICAL")
    db.execute("""
        UPDATE simulation_state SET simulated_at = %s, tick_no = %s, pending_step = false,
            heartbeat_at = clock_timestamp() WHERE farm_id = %s
        """, (end, tick_no, state["farm_id"]))
    return True
