from fastapi import APIRouter

from app import responses as dto
from app.api.monitoring import EQUIPMENT_FIELDS, is_stale, resource_state, simulation
from app.db import connect, lock_state
from app.errors import conflict, error_responses, missing
from app.schemas import EquipmentCommand, EquipmentModeChange, FarmId, Input, RouteId, ScenarioChange, SimulationModeChange
from simulation.operations import close_run, open_run
from simulation.rules import safety_reason

router = APIRouter()


@router.post("/simulation/mode", response_model=dto.SimState, responses=error_responses(404, 409))
def set_mode(body: SimulationModeChange, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        if body.mode == "RUNNING" and state["pending_step"]:
            raise conflict("STEP_PENDING", "Дождитесь завершения одиночного шага.")
        db.execute("UPDATE simulation_state SET mode = %s WHERE farm_id = %s", (body.mode, state["farm_id"]))
        return simulation(db, state["farm_id"])


@router.post("/simulation/step", status_code=202, response_model=dto.SimState, responses=error_responses(404, 409))
def step(body: Input, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        queue_step(db, state)
        return simulation(db, state["farm_id"])


def check_step(state):
    if state["mode"] != "PAUSED":
        raise conflict("MODE_CONFLICT", "Приостановите симуляцию перед одиночным шагом.")
    if state["pending_step"]:
        raise conflict("STEP_PENDING", "Одиночный шаг уже ожидает обработки.")


def queue_step(db, state):
    check_step(state)
    db.execute("UPDATE simulation_state SET pending_step = true WHERE farm_id = %s", (state["farm_id"],))


@router.put("/zones/{id}/scenario", response_model=dto.Scenario, responses=error_responses(404))
def set_scenario(id: RouteId, body: ScenarioChange, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        row = db.execute("""
            UPDATE zone_state SET scenario = %s
            WHERE zone_id IN (SELECT id FROM v_zone_overview WHERE id = %s AND farm_id = %s)
            RETURNING zone_id, scenario
            """, (body.scenario, id, state["farm_id"])).fetchone()
        if row is None:
            raise missing()
        return row


def find_equipment(db, equipment_id, farm_id, *, include_run=False):
    fields = f"{EQUIPMENT_FIELDS}, run_id" if include_run else EQUIPMENT_FIELDS
    row = db.execute(f"""
        SELECT {fields} FROM v_equipment WHERE id = %s
        AND zone_id IN (SELECT id FROM v_zone_overview WHERE farm_id = %s)
        """, (equipment_id, farm_id)).fetchone()
    if row is None:
        raise missing()
    return row


@router.patch("/equipment/{id}/mode", response_model=dto.Equipment, responses=error_responses(404))
def set_equipment_mode(id: RouteId, body: EquipmentModeChange, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        row = find_equipment(db, id, state["farm_id"], include_run=True)
        if row["mode"] != body.mode:
            close_run(db, row["run_id"], state["simulated_at"], "MODE_CHANGED")
            db.execute("UPDATE equipment SET mode = %s, manual_requested = false WHERE id = %s", (body.mode, id))
        return find_equipment(db, id, state["farm_id"])


@router.post("/equipment/{id}/command", response_model=dto.Equipment, responses=error_responses(404, 409))
def command(id: RouteId, body: EquipmentCommand, farm: FarmId | None = None):
    with connect() as db:
        state = lock_state(db, farm)
        equipment = find_equipment(db, id, state["farm_id"], include_run=True)
        if equipment["mode"] != "MANUAL":
            raise conflict("MODE_CONFLICT", "Ручная команда доступна только в режиме MANUAL.")
        requested = body.command == "ON"
        at = state["simulated_at"]
        if requested:
            planting = db.execute("SELECT id FROM plantings WHERE zone_id = %s AND status = 'ACTIVE'",
                                  (equipment["zone_id"],)).fetchone()
            kind = "MOISTURE" if equipment["kind"] == "PUMP" else "TEMP"
            sensor = db.execute("""
                SELECT status, measured_at FROM v_latest_readings WHERE zone_id = %s AND kind = %s
                """, (equipment["zone_id"], kind)).fetchone()
            water = resource_state(db, state["farm_id"])["water_l"] if equipment["kind"] == "PUMP" else 0
            reason = safety_reason(equipment, planting, not is_stale(sensor, at), water)
            if reason == "NO_PLANTING":
                raise conflict("INVALID_STATE", "В зоне нет активной посадки.")
            if reason == "SENSOR_OFFLINE":
                raise conflict(reason, "Нет свежего показания датчика.")
            if reason == "WATER_EMPTY":
                raise conflict(reason, "В баке нет воды.")
            if not equipment["is_on"]:
                open_run(db, equipment, planting["id"], at, "MANUAL")
        else:
            close_run(db, equipment["run_id"], at, "MANUAL_OFF")
        if equipment["manual_requested"] != requested:
            db.execute("UPDATE equipment SET manual_requested = %s WHERE id = %s", (requested, id))
        return find_equipment(db, id, state["farm_id"])
