from fastapi import APIRouter, Request
from starlette.concurrency import run_in_threadpool

from app.assistant.actions import Approval, execute, prepare
from app.assistant.graph import answer
from app.assistant.models import Answer, Confirmation, Draft, Proposal, Question, Receipt
from app.db import connect, resolve_farm
from app.errors import ApiError, error_responses, missing
from app.schemas import RouteId

router = APIRouter(prefix="/farms/{farm_id}/assistant")


def _approval(request: Request):
    token = request.headers["authorization"].split()[-1]
    return Approval.for_session(request.app.state.auth.settings.jwt_key, token)


def _check_farm(farm_id: int, zone_id: int | None = None):
    with connect(snapshot=True) as db:
        resolve_farm(db, farm_id)
        if zone_id is not None and db.execute("""
            SELECT 1 FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
            WHERE g.farm_id = %s AND z.id = %s
            """, (farm_id, zone_id)).fetchone() is None:
            raise missing()


@router.post("", response_model=Answer, responses=error_responses(404))
async def ask(farm_id: RouteId, body: Question, request: Request):
    await run_in_threadpool(_check_farm, farm_id, body.zone_id)
    result = await answer(farm_id, body)
    draft = result.get("draft")
    proposal = None
    message = result.get("commentary", result["defaults"])
    if draft is not None:
        try:
            proposal = await run_in_threadpool(prepare, farm_id, draft, _approval(request))
            message = "Подготовил действие. Проверьте параметры и подтвердите его."
        except ApiError as exc:
            if exc.status not in (404, 409):
                raise
            message = "Подготовить действие не удалось. " + str(exc)
    return Answer(farm_id=farm_id, message=message, source=result["source"],
                  evidence=result["evidence"], proposal=proposal)


@router.post("/prepare", response_model=Proposal, responses=error_responses(404, 409))
def propose(farm_id: RouteId, body: Draft, request: Request):
    return prepare(farm_id, body, _approval(request))


@router.post("/execute", response_model=Receipt, responses=error_responses(404, 409))
def confirm(farm_id: RouteId, body: Confirmation, request: Request):
    return execute(farm_id, body.token, _approval(request))
