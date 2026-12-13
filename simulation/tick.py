from datetime import timedelta
from random import Random

from app.db import lock_state
from simulation.alerts import reconcile
from simulation.model import STEP_MINUTES, apply_scenario, step_zone
from simulation.operations import clear_request, close_run, open_run, use_resources, water_balance
from simulation.rules import safety_reason, should_run, target_reached


def update_zone(db, state, zone, tick_no, end):
    zone_id, farm_id, start = zone["zone_id"], state["farm_id"], state["simulated_at"]
    planting = db.execute("SELECT * FROM plantings WHERE zone_id = %s AND status = 'ACTIVE'", (zone_id,)).fetchone()
    scenario = zone["scenario"]
    temperature, moisture = apply_scenario(
        float(zone["temperature_c"]), float(zone["moisture_pct"]), scenario, zone["scenario_applied"], planting,
    )
    moisture_online = scenario != "SENSOR_OFFLINE"
    total_water = 0
    fan_running = False
    running = []

    for equipment in db.execute("SELECT * FROM v_equipment WHERE zone_id = %s ORDER BY id", (zone_id,)):
        pump = equipment["kind"] == "PUMP"
        value = moisture if pump else temperature
        water = water_balance(db, farm_id) if pump else 0
        safety = safety_reason(equipment, planting, moisture_online if pump else True, water)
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

    rng = Random(f'{state["seed"]}:{tick_no}:{zone_id}')
    temperature, moisture = step_zone(temperature, moisture, total_water, fan_running, scenario, start, rng)
    db.execute("""
        UPDATE zone_state SET temperature_c = %s, moisture_pct = %s, scenario_applied = scenario WHERE zone_id = %s
        """, (temperature, moisture, zone_id))

    for sensor in db.execute("SELECT id, kind, status FROM sensors WHERE zone_id = %s ORDER BY id", (zone_id,)):
        is_temp = sensor["kind"] == "TEMP"
        online = is_temp or moisture_online
        value = temperature if is_temp else moisture
        status = "ONLINE" if online else "OFFLINE"
        if status != sensor["status"]:
            db.execute("UPDATE sensors SET status = %s WHERE id = %s", (status, sensor["id"]))
        if online:
            db.execute("INSERT INTO sensor_readings (sensor_id, planting_id, measured_at, value) VALUES (%s, %s, %s, %s)",
                       (sensor["id"], planting["id"] if planting else None, end, value))
        reconcile(db, farm_id, zone_id, f'SENSOR_OFFLINE_{sensor["kind"]}', not online, end, "CRITICAL")

    for equipment, run_id in running:
        value = moisture if equipment["kind"] == "PUMP" else temperature
        if equipment["mode"] == "AUTO" and target_reached(equipment["kind"], value, planting):
            close_run(db, run_id, end, "TARGET_REACHED")

    if planting is None or moisture_online:
        reconcile(db, farm_id, zone_id, "LOW_MOISTURE", bool(planting and moisture < planting["moisture_min"]), end)
    reconcile(db, farm_id, zone_id, "HIGH_TEMP", bool(planting and temperature > planting["temp_max"]), end)


def tick(db, farm_id=None):
    state = lock_state(db, farm_id)
    if state["mode"] == "PAUSED" and not state["pending_step"]:
        db.execute("UPDATE simulation_state SET heartbeat_at = clock_timestamp() WHERE farm_id = %s", (state["farm_id"],))
        return False
    end = state["simulated_at"] + timedelta(minutes=STEP_MINUTES)
    tick_no = state["tick_no"] + 1
    for zone in db.execute("""
        SELECT s.* FROM zone_state s JOIN zones z ON z.id = s.zone_id
        JOIN greenhouses g ON g.id = z.greenhouse_id WHERE g.farm_id = %s ORDER BY s.zone_id
        """, (state["farm_id"],)):
        update_zone(db, state, zone, tick_no, end)
    reconcile(db, state["farm_id"], None, "WATER_EMPTY", water_balance(db, state["farm_id"]) == 0, end, "CRITICAL")
    db.execute("""
        UPDATE simulation_state SET simulated_at = %s, tick_no = %s, pending_step = false,
            heartbeat_at = clock_timestamp() WHERE farm_id = %s
        """, (end, tick_no, state["farm_id"]))
    return True
