import hashlib
import hmac
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import jwt
from pydantic import ValidationError

from app.api.controls import check_step, queue_step
from app.api.monitoring import resource_state, simulation
from app.api.resources import acknowledge_locked, read_alert, refill_locked
from app.assistant.models import (
    AcknowledgeDraft, Draft, Proposal, Receipt, RefillDraft, StepDraft, StopIrrigationDraft, draft_adapter,
)
from app.briefing.models import Target
from app.briefing.rules import ALERT_TITLES
from app.db import connect, lock_state
from app.errors import conflict, missing
from app.schemas import RefillRequest
from simulation.operations import close_run

PURPOSE = "smartfarm-assistant-confirmation"
LIFETIME = timedelta(minutes=5)


@dataclass(frozen=True)
class Approval:
    key: bytes = field(repr=False)
    session: str = field(repr=False)

    @classmethod
    def for_session(cls, jwt_key: bytes, access_token: str):
        return cls(hmac.digest(jwt_key, PURPOSE.encode(), "sha256"), hashlib.sha256(access_token.encode()).hexdigest())

    def sign(self, farm_id: int, draft: Draft, tick: int | None, expiry: datetime,
             expected_run: tuple[int, int] | None = None):
        action = draft.model_dump(mode="json")
        if isinstance(draft, RefillDraft):
            action["quantity_l"] = float(draft.quantity_l)
        claims = {
            "iss": PURPOSE, "aud": PURPOSE, "sub": self.session, "jti": str(uuid4()),
            "exp": expiry, "farm_id": farm_id, "action": action, "tick": tick,
        }
        if expected_run is not None:
            claims["expected_run"] = {"equipment_id": expected_run[0], "run_id": expected_run[1]}
        return jwt.encode(claims, self.key, algorithm="HS256")

    def verify(self, farm_id: int, token: str):
        try:
            claims = jwt.decode(token, self.key, algorithms=["HS256"], issuer=PURPOSE, audience=PURPOSE,
                                subject=self.session, options={"require": ["exp", "jti", "sub"], "strict_aud": True})
            if claims.get("farm_id") != farm_id:
                raise ValueError("Wrong farm")
            draft = draft_adapter.validate_python(claims["action"])
            expected_run = claims.get("expected_run")
            if isinstance(draft, StopIrrigationDraft):
                if (not isinstance(expected_run, dict) or set(expected_run) != {"equipment_id", "run_id"}
                        or any(type(expected_run[key]) is not int or expected_run[key] <= 0
                               for key in ("equipment_id", "run_id"))):
                    raise ValueError("Missing expected run")
            elif expected_run is not None:
                raise ValueError("Unexpected run claim")
            return draft, claims["tick"], UUID(claims["jti"]), expected_run
        except (jwt.InvalidTokenError, ValidationError, ValueError, KeyError, TypeError):
            raise conflict("INVALID_PROPOSAL", "Предложение недействительно или истекло. Подготовьте новое.") from None


def alert_target(farm_id, row):
    return Target(kind="alerts", farm_id=farm_id, zone_id=row["zone_id"], event_id=row["id"])


def liters(value):
    return format(value.normalize(), "f").replace(".", ",")


def prepare(farm_id: int, draft: Draft, approval: Approval) -> Proposal:
    tick = None
    expected_run = None
    with connect(snapshot=True) as db:
        state = simulation(db, farm_id)
        if isinstance(draft, AcknowledgeDraft):
            row = read_alert(db, farm_id, draft.alert_id)
            if row["status"] != "OPEN":
                raise conflict("INVALID_STATE", "Это событие уже обработано. Обновите список событий.")
            title = "Подтвердить событие"
            detail = ALERT_TITLES[row["code"]] + ". Событие останется в журнале."
            target = alert_target(farm_id, row)
        elif isinstance(draft, RefillDraft):
            resource_state(db, farm_id)
            title = f"Добавить {liters(draft.quantity_l)} л воды"
            detail = "В журнале ресурсов появится запись о пополнении бака."
            target = Target(kind="resources", farm_id=farm_id)
        elif isinstance(draft, StopIrrigationDraft):
            zone = db.execute("""
                SELECT z.name, g.name AS greenhouse_name
                FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
                WHERE g.farm_id = %s AND z.id = %s
                """, (farm_id, draft.zone_id)).fetchone()
            if zone is None:
                raise missing()
            pump = db.execute("""
                SELECT e.id AS equipment_id, v.run_id
                FROM equipment e JOIN v_equipment v ON v.id = e.id
                JOIN equipment_runs r ON r.id = v.run_id
                WHERE e.zone_id = %s AND e.kind = 'PUMP' AND e.mode = 'MANUAL'
                AND e.manual_requested AND v.is_on AND r.mode = 'MANUAL'
                """, (draft.zone_id,)).fetchone()
            if pump is None:
                raise conflict("INVALID_STATE", "В этой зоне нет работающего насоса в ручном режиме.")
            title = "Остановить ручной полив"
            detail = (f"Ручной полив зоны «{zone['greenhouse_name']} / {zone['name']}» будет остановлен. "
                      "Перед подтверждением проверяется тот же запуск насоса.")
            target = Target(kind="zone", farm_id=farm_id, zone_id=draft.zone_id)
            tick = None
            expected_run = (pump["equipment_id"], pump["run_id"])
        else:
            check_step(state)
            if not state["worker_alive"]:
                raise conflict("WORKER_OFFLINE", "Дождитесь подключения симулятора.")
            tick = state["tick_no"]
            title = "Сделать один шаг симуляции"
            detail = "Модельное время продвинется на 5 минут. Автоматика обработает зоны выбранной фермы."
            target = Target(kind="dashboard", farm_id=farm_id)
    expiry = datetime.now(UTC) + LIFETIME
    return Proposal(title=title, detail=detail, target=target, expires_at=expiry,
                    token=approval.sign(farm_id, draft, tick, expiry, expected_run))


def execute(farm_id: int, token: str, approval: Approval) -> Receipt:
    draft, expected_tick, operation, expected_run = approval.verify(farm_id, token)
    with connect() as db:
        state = lock_state(db, farm_id)
        if isinstance(draft, AcknowledgeDraft):
            row = acknowledge_locked(db, state, draft.alert_id)
            return Receipt(message="Событие подтверждено.", status="completed", target=alert_target(farm_id, row))
        if isinstance(draft, RefillDraft):
            result = refill_locked(db, state, RefillRequest(operation_key=operation, quantity_l=draft.quantity_l))
            return Receipt(message=f"Пополнение записано. Остаток воды {liters(result['water_l'])} л.",
                           status="completed", target=Target(kind="resources", farm_id=farm_id))
        if isinstance(draft, StopIrrigationDraft):
            # The signed run identity prevents a stale confirmation from stopping a later irrigation.
            row = db.execute("""
                SELECT e.id, e.mode, e.manual_requested, v.is_on, v.run_id, r.mode AS run_mode
                FROM equipment e JOIN zones z ON z.id = e.zone_id
                JOIN greenhouses g ON g.id = z.greenhouse_id
                JOIN v_equipment v ON v.id = e.id
                LEFT JOIN equipment_runs r ON r.id = v.run_id
                WHERE e.id = %s AND e.zone_id = %s AND g.farm_id = %s AND e.kind = 'PUMP'
                """, (expected_run["equipment_id"], draft.zone_id, farm_id)).fetchone()
            if (row is None or row["mode"] != "MANUAL" or not row["manual_requested"] or not row["is_on"]
                    or row["run_id"] != expected_run["run_id"] or row["run_mode"] != "MANUAL"):
                raise conflict("PROPOSAL_STALE", "Запуск полива изменился. Подготовьте новое предложение.")
            close_run(db, expected_run["run_id"], state["simulated_at"], "MANUAL_OFF")
            db.execute("UPDATE equipment SET manual_requested = false WHERE id = %s", (row["id"],))
            return Receipt(message="Ручной полив остановлен.", status="completed",
                           target=Target(kind="zone", farm_id=farm_id, zone_id=draft.zone_id))
        if isinstance(draft, StepDraft):
            if state["tick_no"] != expected_tick:
                raise conflict("PROPOSAL_STALE", "Модельное время уже изменилось. Подготовьте новый шаг.")
            if not state["pending_step"]:
                if not simulation(db, farm_id)["worker_alive"]:
                    raise conflict("WORKER_OFFLINE", "Дождитесь подключения симулятора.")
                queue_step(db, state)
            return Receipt(message="Одиночный шаг поставлен в очередь.", status="scheduled",
                           target=Target(kind="dashboard", farm_id=farm_id))
