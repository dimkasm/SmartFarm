import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import jwt
import pytest
from langchain_openai import ChatOpenAI

from app.assistant import graph
from app.assistant.actions import Approval
from app.assistant.models import StepDraft
from app.briefing.graph import POLZA_MODEL, POLZA_URL
from app.db import connect
from app.settings import AuthSettings
from simulation.tick import tick

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures/farm_briefing.sql"


@pytest.fixture
def farms(api, monkeypatch):
    monkeypatch.delenv("POLZA_API_KEY", raising=False)
    with connect() as db:
        db.execute(FIXTURE.read_text())
        rows = db.execute("SELECT id FROM farms WHERE name LIKE 'Демо сводки%' ORDER BY id").fetchall()
    return tuple(row["id"] for row in rows)


def path(farm, suffix=""):
    return f"/api/v1/farms/{farm}/assistant{suffix}"


def propose(api, farm, kind, **args):
    response = api.post(path(farm, "/prepare"), json={"kind": kind, **args})
    assert response.status_code == 200, response.text
    return response.json()["token"]


def confirm(api, farm, token):
    return api.post(path(farm, "/execute"), json={"token": token})


def test_local_reads_are_scoped_and_current_measurements_have_links(api, farms):
    north, valley = farms
    response = api.post(path(north), json={"question": "Что с температурой и остатком воды?"})
    assert response.status_code == 200
    body = response.json()
    assert body["source"] == "local" and body["proposal"] is None
    assert {fact["target"]["farm_id"] for fact in body["evidence"]} == {north}
    assert all("Долина" not in fact["label"] for fact in body["evidence"])
    assert any(fact["value"] == "32.0000" and fact["target"]["reading_id"] for fact in body["evidence"])
    assert all(fact["value"] is None for fact in body["evidence"] if "без свежих" in fact["label"])
    second = api.post(path(valley), json={"question": "Какая температура и сколько воды?"}).json()
    assert {fact["value"] for fact in second["evidence"]} == {"73.0000", "33.0000", "58.0000"}


def test_zone_scope_is_owned_bounded_and_links_only_selected_zone(api, farms):
    north, valley = farms
    with connect(snapshot=True) as db:
        north_zone = db.execute("""
            SELECT z.id FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
            WHERE g.farm_id = %s AND z.name = 'Грядка с томатами'
            """, (north,)).fetchone()["id"]
        valley_zone = db.execute("""
            SELECT z.id FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
            WHERE g.farm_id = %s
            """, (valley,)).fetchone()["id"]

    response = api.post(path(north), json={
        "question": "Что известно об этой зоне?",
        "zone_id": north_zone,
        "history": [
            {"role": "user", "content": "Что с посадкой и поливом?"},
            {"role": "assistant", "content": "Проверю факты этой зоны."},
        ],
    })
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["source"] == "local" and body["proposal"] is None
    assert body["evidence"]
    assert all(fact["target"]["farm_id"] == north and fact["target"]["zone_id"] == north_zone
               for fact in body["evidence"])
    assert {fact["kind"] for fact in body["evidence"]} >= {
        "moisture", "temperature", "irrigation", "scenario", "planting", "equipment",
    }
    assert any(fact["target"]["reading_id"] for fact in body["evidence"] if fact["kind"] == "moisture")
    assert any(fact["target"]["run_id"] for fact in body["evidence"] if fact["kind"] == "irrigation")

    assert api.post(path(north), json={"question": "Что в зоне?", "zone_id": valley_zone}).status_code == 404
    assert api.post(path(north), json={"question": "Что в зоне?", "zone_id": 0}).status_code == 422
    assert api.post(path(north), json={
        "question": "Что в зоне?", "history": [{"role": "user", "content": "вопрос"}] * 13,
    }).status_code == 422
    assert api.post(path(north), json={
        "question": "Что в зоне?", "history": [{"role": "assistant", "content": "x" * 501}],
    }).status_code == 422
    # Older clients may keep sending the single previous_question field.
    assert api.post(path(north), json={"question": "А сколько воды?", "previous_question": "Остаток воды?"}).status_code == 200


def test_proposals_require_confirmation_and_validate_target_and_session(api, farms):
    north, valley = farms
    alert = api.get("/api/v1/alerts", params={"farm": north}).json()["items"][0]
    request = api.post(path(valley, "/prepare"), json={"kind": "prepare_acknowledgement", "alert_id": alert["id"]})
    assert request.status_code == 404
    token = propose(api, north, "prepare_acknowledgement", alert_id=alert["id"])
    assert api.get("/api/v1/alerts", params={"farm": north}).json()["items"][0]["status"] == "OPEN"
    assert confirm(api, valley, token).json()["error"]["code"] == "INVALID_PROPOSAL"
    assert confirm(api, north, token + "abc").status_code == 409
    assert api.post(path(north, "/prepare"), json={"kind": "prepare_refill", "quantity_l": -1}).status_code == 422
    assert api.post(path(north, "/prepare"), json={"kind": "shell", "command": "ignored"}).status_code == 422

    header = api.headers.pop("Authorization")
    assert confirm(api, north, token).status_code == 401
    access = header.removeprefix("Bearer ")
    key = AuthSettings.from_env().jwt_key
    claims = jwt.decode(access, key, algorithms=["HS256"], audience="smartfarm-api")
    claims["iat"] -= 1
    claims["exp"] -= 1
    another = jwt.encode(claims, key, algorithm="HS256", headers={"typ": "at+jwt"})
    api.headers["Authorization"] = "Bearer " + another
    assert confirm(api, north, token).json()["error"]["code"] == "INVALID_PROPOSAL"
    api.headers["Authorization"] = header
    assert confirm(api, north, token).json()["status"] == "completed"
    assert confirm(api, north, token).status_code == 200
    assert api.get("/api/v1/alerts", params={"farm": north}).json()["items"][0]["status"] == "ACKNOWLEDGED"


def test_refill_and_step_replays_cannot_repeat_an_operation(api, farms):
    north, valley = farms
    token = propose(api, north, "prepare_refill", quantity_l=12.25)
    assert api.get("/api/v1/resources", params={"farm": north}).json()["water_l"] == 0
    assert confirm(api, north, token).status_code == 200
    assert confirm(api, north, token).status_code == 200
    assert api.get("/api/v1/resources", params={"farm": north}).json()["water_l"] == 12.25
    assert api.get("/api/v1/resources", params={"farm": valley}).json()["water_l"] == 73
    assert api.post(path(north, "/prepare"), json={"kind": "prepare_step"}).json()["error"]["code"] == "WORKER_OFFLINE"
    with connect() as db:
        db.execute("UPDATE simulation_state SET heartbeat_at = clock_timestamp() WHERE farm_id = %s", (north,))
    token = propose(api, north, "prepare_step")
    assert confirm(api, north, token).json()["status"] == "scheduled"
    assert confirm(api, north, token).json()["status"] == "scheduled"
    with connect() as db:
        assert tick(db, north)
    assert confirm(api, north, token).json()["error"]["code"] == "PROPOSAL_STALE"
    assert api.get("/api/v1/simulation", params={"farm": north}).json()["tick_no"] == 1
    assert api.get("/api/v1/simulation", params={"farm": valley}).json()["tick_no"] == 0
    access = api.headers["Authorization"].removeprefix("Bearer ")
    approval = Approval.for_session(AuthSettings.from_env().jwt_key, access)
    expired = approval.sign(north, StepDraft(kind="prepare_step"), 1, datetime.now(UTC) - timedelta(seconds=1))
    assert confirm(api, north, expired).json()["error"]["code"] == "INVALID_PROPOSAL"


def test_real_model_adapter_routes_tools_without_writing_until_confirmation(api, farms, monkeypatch):
    north, valley = farms
    requests = []
    chosen_id = api.get("/api/v1/alerts", params={"farm": north}).json()["items"][0]["id"]

    async def transport(request):
        body = json.loads(request.content)
        requests.append(body)
        assert request.url == httpx.URL(POLZA_URL + "chat/completions")
        assert body["model"] == POLZA_MODEL
        analyst = any(tool["function"]["name"] == "read_events" for tool in body["tools"])
        if not analyst:
            data = json.loads(body["messages"][-1]["content"])
            assert {fact["alert_id"] for fact in data["facts"] if "alert_id" in fact} == {chosen_id}
        name, args = ("read_events", {}) if analyst else ("prepare_acknowledgement", {"alert_id": chosen_id})
        return httpx.Response(200, json={
            "id": "test", "object": "chat.completion", "created": 1, "model": POLZA_MODEL,
            "choices": [{"index": 0, "finish_reason": "tool_calls", "message": {
                "role": "assistant", "content": None, "tool_calls": [
                    {"type": "function", "id": "call", "function": {"name": name, "arguments": json.dumps(args)}},
                ],
            }}],
        })

    transport_client = httpx.AsyncClient(transport=httpx.MockTransport(transport))
    llm = ChatOpenAI(model=POLZA_MODEL, base_url=POLZA_URL, use_responses_api=False,
                     api_key="fixture-key", max_retries=0, http_async_client=transport_client)
    monkeypatch.setenv("POLZA_API_KEY", "fixture-key")
    monkeypatch.setattr(graph, "polza_client", lambda _: llm)
    try:
        response = api.post(path(north), json={"question": "Подтверди событие про пустой бак"})
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["source"] == "model" and len(requests) == 2
        assert body["proposal"]["target"]["farm_id"] == north
        assert api.get("/api/v1/alerts", params={"farm": north}).json()["items"][0]["status"] == "OPEN"
        token = body["proposal"]["token"]
        assert confirm(api, valley, token).status_code == 409
        assert confirm(api, north, token).status_code == 200
    finally:
        asyncio.run(transport_client.aclose())


def test_scoped_chat_can_prepare_and_recheck_manual_irrigation_stop(api, farms, monkeypatch):
    north, _ = farms
    with connect() as db:
        zone_id = db.execute("""
            SELECT z.id FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
            WHERE g.farm_id = %s AND z.name = 'Грядка с томатами'
            """, (north,)).fetchone()["id"]
        equipment_id = db.execute("SELECT id FROM equipment WHERE zone_id = %s AND kind = 'PUMP'",
                                  (zone_id,)).fetchone()["id"]
        db.execute("UPDATE resource_balances SET water_l = 100 WHERE farm_id = %s", (north,))

    api.patch(f"/api/v1/equipment/{equipment_id}/mode", params={"farm": north}, json={"mode": "MANUAL"})
    started = api.post(f"/api/v1/equipment/{equipment_id}/command", params={"farm": north}, json={"command": "ON"})
    assert started.status_code == 200, started.text
    with connect(snapshot=True) as db:
        first_run = db.execute("SELECT run_id FROM v_equipment WHERE id = %s", (equipment_id,)).fetchone()["run_id"]

    requests = []

    async def transport(request):
        body = json.loads(request.content)
        requests.append(body)
        assert request.url == httpx.URL(POLZA_URL + "chat/completions")
        assert body["model"] == POLZA_MODEL
        data = json.loads(body["messages"][-1]["content"])
        assert data["zone_id"] == zone_id
        assert data["history"]
        assert all(fact["farm_id"] == north and fact["zone_id"] == zone_id for fact in data["facts"])
        assert {fact["kind"] for fact in data["facts"]} >= {"planting", "equipment", "scenario", "moisture"}
        assert any(tool["function"]["name"] == "prepare_stop_irrigation" for tool in body["tools"])
        return httpx.Response(200, json={
            "id": "test", "object": "chat.completion", "created": 1, "model": POLZA_MODEL,
            "choices": [{"index": 0, "finish_reason": "tool_calls", "message": {
                "role": "assistant", "content": None, "tool_calls": [{
                    "type": "function", "id": "call", "function": {
                        "name": "prepare_stop_irrigation", "arguments": json.dumps({"zone_id": zone_id}),
                    },
                }],
            }}],
        })

    transport_client = httpx.AsyncClient(transport=httpx.MockTransport(transport))
    llm = ChatOpenAI(model=POLZA_MODEL, base_url=POLZA_URL, use_responses_api=False,
                     api_key="fixture-key", max_retries=0, http_async_client=transport_client)
    monkeypatch.setenv("POLZA_API_KEY", "fixture-key")
    monkeypatch.setattr(graph, "polza_client", lambda _: llm)
    history = [{"role": "user", "content": "Останови ручной полив, если насос ещё работает."}]
    try:
        response = api.post(path(north), json={
            "question": "Останови ручной полив этой зоны.", "zone_id": zone_id, "history": history,
        })
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["source"] == "model" and len(requests) == 1
        assert body["proposal"]["target"]["farm_id"] == north
        assert body["proposal"]["target"]["zone_id"] == zone_id
        zone = api.get(f"/api/v1/zones/{zone_id}", params={"farm": north}).json()
        pump = next(item for item in zone["equipment"] if item["kind"] == "PUMP")
        assert pump["is_on"]

        # A tool call cannot authorize an action from history if the current question is only informational.
        followup = api.post(path(north), json={
            "question": "А что известно о посадке?", "zone_id": zone_id,
            "history": history + [{"role": "assistant", "content": "Насос работает."}],
        })
        assert followup.status_code == 200, followup.text
        assert followup.json()["proposal"] is None
        assert followup.json()["source"] == "local"
        zone = api.get(f"/api/v1/zones/{zone_id}", params={"farm": north}).json()
        assert next(item for item in zone["equipment"] if item["kind"] == "PUMP")["is_on"]

        # Stop and restart to prove the old signed proposal cannot affect the replacement run.
        api.post(f"/api/v1/equipment/{equipment_id}/command", params={"farm": north}, json={"command": "OFF"})
        api.post(f"/api/v1/equipment/{equipment_id}/command", params={"farm": north}, json={"command": "ON"})
        with connect(snapshot=True) as db:
            replacement_run = db.execute("SELECT run_id FROM v_equipment WHERE id = %s",
                                         (equipment_id,)).fetchone()["run_id"]
        assert replacement_run != first_run
        stale = confirm(api, north, body["proposal"]["token"])
        assert stale.status_code == 409 and stale.json()["error"]["code"] == "PROPOSAL_STALE"
        zone = api.get(f"/api/v1/zones/{zone_id}", params={"farm": north}).json()
        assert next(item for item in zone["equipment"] if item["kind"] == "PUMP")["is_on"]

        token = propose(api, north, "prepare_stop_irrigation", zone_id=zone_id)
        result = confirm(api, north, token)
        assert result.status_code == 200 and result.json()["target"]["zone_id"] == zone_id
        zone = api.get(f"/api/v1/zones/{zone_id}", params={"farm": north}).json()
        assert not next(item for item in zone["equipment"] if item["kind"] == "PUMP")["is_on"]
        replay = confirm(api, north, token)
        assert replay.status_code == 409 and replay.json()["error"]["code"] == "PROPOSAL_STALE"
    finally:
        asyncio.run(transport_client.aclose())
