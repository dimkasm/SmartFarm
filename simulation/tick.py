from datetime import timedelta

from app.db import lock_state
from simulation.alerts import reconcile
from simulation.model import STEP_MINUTES, apply_scenario, step_zone, zone_rng
from simulation.operations import clear_request, close_run, open_run, use_resources, water_balance
from simulation.rules import as_decimal, safety_reason, should_run, target_reached


def _load_zones(db, farm_id):
    """Read one locked farm in batches. Zone IDs are globally unique, names are not."""
    zones = {}
    for row in db.execute("""
        SELECT s.* FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
        LEFT JOIN zone_state s ON s.zone_id = z.id WHERE g.farm_id = %s ORDER BY z.id
        """, (farm_id,)):
        if row["zone_id"] is None:
            # Omitting a zone could leave an open run unaccounted for.
            raise RuntimeError("Missing zone state")
        zones[row["zone_id"]] = {**row, "planting": None, "sensors": {}, "equipment": [], "alerts": set()}
    if not zones:
        return []
    ids = list(zones)
    for row in db.execute("""
        SELECT id, zone_id, temp_max, temp_target, moisture_min, moisture_target
        FROM plantings WHERE zone_id = ANY(%s) AND status = 'ACTIVE'
        """, (ids,)):
        zones[row["zone_id"]]["planting"] = row
    for row in db.execute("SELECT id, zone_id, kind, status FROM sensors WHERE zone_id = ANY(%s)", (ids,)):
        zones[row["zone_id"]]["sensors"][row["kind"]] = row
    for row in db.execute("SELECT * FROM v_equipment WHERE zone_id = ANY(%s) ORDER BY zone_id, id", (ids,)):
        zones[row["zone_id"]]["equipment"].append(row)
    for row in db.execute("""
        SELECT zone_id, code FROM alerts
        WHERE farm_id = %s AND zone_id = ANY(%s) AND status <> 'RESOLVED'
        """, (farm_id, ids)):
        zones[row["zone_id"]]["alerts"].add(row["code"])
    return zones.values()


def update_zone(db, state, zone, tick_no, end, water):
    """Apply one interval and return the remaining farm water and any running pump."""
    zone_id, farm_id, start = zone["zone_id"], state["farm_id"], state["simulated_at"]
    planting, sensors, scenario = zone["planting"], zone["sensors"], zone["scenario"]

    def alert(code, active, severity="WARNING"):
        # An acknowledged incident is still active. Write only on transitions.
        if (code in zone["alerts"]) != active:
            reconcile(db, farm_id, zone_id, code, active, end, severity)

    temperature, moisture = apply_scenario(
        float(zone["temperature_c"]), float(zone["moisture_pct"]), scenario, zone["scenario_applied"], planting,
    )
    # Status is from the last tick: a sensor can recover now. A missing sensor
    # must not be replaced by an unobservable physical value.
    moisture_online = "MOISTURE" in sensors and scenario != "SENSOR_OFFLINE"
    temp_online = "TEMP" in sensors
    total_water = 0
    fan_running = False
    running = []

    for equipment in zone["equipment"]:
        pump = equipment["kind"] == "PUMP"
        value = moisture if pump else temperature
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
            water -= actual_water
            total_water += float(actual_water)
            if water == 0:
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
        alert(f"SENSOR_OFFLINE_{kind}", not online, "CRITICAL")

    open_pump = None
    for equipment, run_id in running:
        value = moisture if equipment["kind"] == "PUMP" else temperature
        if equipment["mode"] == "AUTO" and target_reached(equipment["kind"], value, planting):
            close_run(db, run_id, end, "TARGET_REACHED")
        elif equipment["kind"] == "PUMP":
            open_pump = (equipment, run_id)

    if planting is None or moisture_online:
        alert("LOW_MOISTURE", planting is not None and as_decimal(moisture) < planting["moisture_min"])
    if planting is None or temp_online:
        alert("HIGH_TEMP", planting is not None and as_decimal(temperature) > planting["temp_max"])
    return water, open_pump


def tick(db, farm_id=None):
    state = lock_state(db, farm_id)
    farm_id = state["farm_id"]
    if state["mode"] == "PAUSED" and not state["pending_step"]:
        db.execute("UPDATE simulation_state SET heartbeat_at = clock_timestamp() WHERE farm_id = %s", (farm_id,))
        return False

    end = state["simulated_at"] + timedelta(minutes=STEP_MINUTES)
    tick_no = state["tick_no"] + 1
    water = water_balance(db, farm_id)
    open_pumps = []
    for zone in _load_zones(db, farm_id):
        water, pump = update_zone(db, state, zone, tick_no, end, water)
        if pump is not None:
            open_pumps.append(pump)
    if water != water_balance(db, farm_id):
        raise RuntimeError("Water balance disagrees with ledger")
    if water == 0:
        # A later zone depleted this farm's tank. Earlier pumps ran the full
        # interval; the partial pump was already stopped at its exact end.
        for equipment, run_id in open_pumps:
            close_run(db, run_id, end, "WATER_EMPTY")
            clear_request(db, equipment)
    reconcile(db, farm_id, None, "WATER_EMPTY", water == 0, end, "CRITICAL")
    db.execute("""
        UPDATE simulation_state SET simulated_at = %s, tick_no = %s, pending_step = false,
            heartbeat_at = clock_timestamp() WHERE farm_id = %s
        """, (end, tick_no, farm_id))
    return True
