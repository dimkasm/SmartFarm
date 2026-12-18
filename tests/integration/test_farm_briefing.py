import asyncio
import json
from pathlib import Path

import httpx
import pytest
from langchain_openai import ChatOpenAI

from app.briefing import graph
from app.db import connect

PREFIX = "/api/v1"
FIXTURE = Path(__file__).resolve().parents[1] / "fixtures/farm_briefing.sql"


@pytest.fixture
def farms(api, monkeypatch):
    monkeypatch.delenv("POLZA_API_KEY", raising=False)
    monkeypatch.delenv("SMARTFARM_BRIEFING_READING_MAX_AGE_MINUTES", raising=False)
    with connect() as db:
        db.execute(FIXTURE.read_text())
        ids = db.execute("SELECT id FROM farms WHERE name LIKE 'Демо сводки%' ORDER BY id").fetchall()
    return tuple(row["id"] for row in ids)


def briefing(api, farm_id):
    response = api.get(f"{PREFIX}/farms/{farm_id}/briefing")
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    return response.json()


def test_snapshot_is_read_only_scoped_and_links_to_exact_evidence(api, farms):
    first, second = farms
    with connect(snapshot=True) as db:
        before = db.execute("SELECT xmin, * FROM simulation_state ORDER BY farm_id").fetchall()
        water_before = db.execute("SELECT xmin, * FROM resource_balances ORDER BY farm_id").fetchall()
        alerts_before = db.execute("SELECT xmin, * FROM alerts ORDER BY id").fetchall()

    north = briefing(api, first)
    # Query scope never supersedes the farm named in the path.
    valley = api.get(f"{PREFIX}/farms/{second}/briefing", params={"farm": first}).json()
    assert north["farm_id"] == first and valley["farm_id"] == second
    assert north["data_as_of"] == "2026-01-03T09:20:00Z"
    assert valley["data_as_of"] == "2026-01-09T08:00:00Z"
    assert north["completeness"] == "partial" and valley["completeness"] == "complete"
    assert [(item["code"], item["priority"]) for item in north["items"]] == [
        ("WATER_EMPTY", "high"), ("LOW_MOISTURE", "medium"), ("MOISTURE_SENSOR", "medium"),
    ]
    assert [item["code"] for item in valley["items"]] == ["HIGH_TEMP"]
    assert north["water"]["value"] == "0.0000" and valley["water"]["value"] == "73.0000"
    assert "Долин" not in repr(north) and "Северная" not in repr(valley)
    assert north["explanation_source"] == "template"
    assert len(north["items"][0]["facts"]) == 2  # one farm-level incident, plus balance
    measurement = north["items"][1]["facts"][0]
    assert (measurement["value"], measurement["unit"], measurement["threshold"]) == ("32.0000", "%", "35.0000")
    assert all(fact["value"] is None for fact in north["items"][2]["facts"])
    assert all("ровно на пороге" not in item["title"] for item in north["items"])
    assert any("ровно на пороге" in zone["name"] and zone["last_irrigation"] is None for zone in north["zones"])
    assert north["zones"][0]["last_irrigation"]["at"] == "2026-01-03T07:20:00Z"
    for source, field, segment in (
        (measurement, "reading_id", "readings"),
        (north["zones"][0]["last_irrigation"], "run_id", "irrigation"),
    ):
        target = source["target"]
        url = f'{PREFIX}/zones/{target["zone_id"]}/{segment}/{target[field]}'
        exact = api.get(url, params={"farm": first})
        assert exact.status_code == 200
        actual_timestamp = exact.json().get("measured_at") or exact.json()["started_at"]
        assert actual_timestamp.replace("+00:00", "Z") == source["at"]
        assert api.get(url, params={"farm": second}).status_code == 404

    with connect(snapshot=True) as db:
        assert db.execute("SELECT xmin, * FROM simulation_state ORDER BY farm_id").fetchall() == before
        assert db.execute("SELECT xmin, * FROM resource_balances ORDER BY farm_id").fetchall() == water_before
        assert db.execute("SELECT xmin, * FROM alerts ORDER BY id").fetchall() == alerts_before


def test_no_key_auth_errors_archive_and_empty_data(api, farms):
    first, second = farms
    token = api.headers.pop("Authorization")
    response = api.get(f"{PREFIX}/farms/{first}/briefing")
    assert response.status_code == 401 and response.json()["error"]["code"] == "UNAUTHORIZED"
    api.headers["Authorization"] = token
    response = api.get(f"{PREFIX}/farms/{2**63 - 1}/briefing")
    assert response.status_code == 404 and response.json()["error"]["code"] == "NOT_FOUND"
    assert api.get(f"{PREFIX}/farms/0/briefing").status_code == 422
    with connect() as db:
        db.execute("DELETE FROM simulation_state WHERE farm_id = %s", (second,))
        empty_id = db.execute("INSERT INTO farms (name) VALUES ('Пустой архив') RETURNING id").fetchone()["id"]
    archive = briefing(api, second)
    assert (archive["time_mode"], archive["completeness"], archive["data_as_of"]) == (
        "historical", "partial", "2026-01-09T08:00:00Z",
    )
    assert archive["items"] == []
    empty = briefing(api, empty_id)
    assert empty["items"] == [] and empty["data_as_of"] is None and empty["completeness"] == "none"


def test_sensor_boundaries_and_active_offline_event(api, farms, monkeypatch):
    first, _ = farms
    with connect() as db:
        zone = db.execute("""
            SELECT z.id FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
            WHERE g.farm_id = %s AND z.name = 'Грядка ровно на пороге'
            """, (first,)).fetchone()["id"]
        db.execute("""
            UPDATE sensor_readings SET value = 34.99
            WHERE sensor_id = (SELECT id FROM sensors WHERE zone_id = %s AND kind = 'MOISTURE')
            """, (zone,))
    assert any(item["target"]["zone_id"] == zone and item["code"] == "LOW_MOISTURE"
               for item in briefing(api, first)["items"])
    monkeypatch.setenv("SMARTFARM_BRIEFING_READING_MAX_AGE_MINUTES", "9")
    assert any(item["target"]["zone_id"] == zone and item["code"] == "MOISTURE_SENSOR"
               for item in briefing(api, first)["items"])
    with connect() as db:
        db.execute("UPDATE sensors SET status = 'OFFLINE' WHERE zone_id = %s AND kind = 'MOISTURE'", (zone,))
        db.execute("""
            INSERT INTO alerts (farm_id, zone_id, code, status, severity, opened_at, acknowledged_at)
            SELECT farm_id, %s, 'SENSOR_OFFLINE_MOISTURE', 'ACKNOWLEDGED', 'CRITICAL', simulated_at, simulated_at
            FROM simulation_state WHERE farm_id = %s
            """, (zone, first))
    warnings = [item for item in briefing(api, first)["items"] if item["target"]["zone_id"] == zone]
    assert [(item["code"], item["priority"]) for item in warnings] == [("SENSOR_OFFLINE_MOISTURE", "high")]
    assert all(fact["value"] is None for fact in warnings[0]["facts"])


def test_limit_and_stable_order_by_priority_time_and_id(api, farms):
    first, _ = farms
    with connect() as db:
        db.execute("""
            INSERT INTO alerts (farm_id, zone_id, code, severity, opened_at)
            SELECT g.farm_id, z.id, code.value, 'WARNING',
                   s.simulated_at + CASE WHEN code.value = 'HIGH_TEMP' THEN interval '0 minutes' ELSE interval '-5 minutes' END
            FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
            JOIN simulation_state s ON s.farm_id = g.farm_id
            CROSS JOIN (VALUES ('HIGH_TEMP'), ('SENSOR_OFFLINE_TEMP')) AS code(value)
            WHERE g.farm_id = %s ORDER BY z.id, code.value
            """, (first,))
    result = briefing(api, first)
    items = result["items"]
    assert len(items) == 5 and all(item["priority"] == "high" for item in items)
    assert [item["at"] for item in items] == sorted((item["at"] for item in items), reverse=True)
    at_clock = [item["target"]["event_id"] for item in items if item["at"] == result["data_as_of"]]
    assert at_clock == sorted(at_clock)


def test_model_transport_and_grounded_fallback(api, farms, monkeypatch):
    first, _ = farms
    baseline = briefing(api, first)
    model_content = "[1,2,1]"
    calls = []

    async def transport(request):
        body = json.loads(request.content)
        calls.append(body)
        assert request.url == httpx.URL("https://polza.ai/api/v1/chat/completions")
        assert body["model"] == "deepseek/deepseek-v4.1-flash-1214"
        assert "tools" not in body
        if model_content == "HTTP ERROR":
            return httpx.Response(503, json={"error": {"message": "provider offline"}})
        return httpx.Response(200, json={
            "id": "test", "object": "chat.completion", "created": 1, "model": body["model"],
            "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": model_content}}],
        })

    client = ChatOpenAI(model=graph.POLZA_MODEL, base_url=graph.POLZA_URL, use_responses_api=False,
                        api_key="fixture-key", max_retries=0,
                        http_async_client=httpx.AsyncClient(transport=httpx.MockTransport(transport)))
    monkeypatch.setenv("POLZA_API_KEY", "fixture-key")
    monkeypatch.setattr(graph, "polza_client", lambda _: client)
    settings_path = f"{PREFIX}/profile/features"
    assert api.patch(settings_path, json={"feature": "ai_reports", "enabled": False}).status_code == 200
    assert briefing(api, first)["items"] == baseline["items"]
    assert calls == []
    assert api.patch(settings_path, json={"feature": "ai_reports", "enabled": True}).status_code == 200

    result = briefing(api, first)
    assert len(calls) == 1
    payload = calls[0]["messages"][-1]["content"]
    assert "Долина" not in payload and "Северная" not in payload and "Грядка" not in payload
    assert result["explanation_source"] == "model"
    assert "подтверждённого запуска насоса" in result["items"][1]["explanation"]
    assert [item["facts"] for item in result["items"]] == [item["facts"] for item in baseline["items"]]
    for model_content in ('[1,"влажность 99%",1]', '[1,99,1]', '[1,true,1]', "HTTP ERROR"):
        result = briefing(api, first)
        assert result["explanation_source"] == "template"
        assert result["items"] == baseline["items"]

    class SlowModel:
        async def ainvoke(self, _messages):
            await asyncio.sleep(10)

    monkeypatch.setattr(graph, "MODEL_TIMEOUT", 0.01)
    monkeypatch.setattr(graph, "polza_client", lambda _: SlowModel())
    assert briefing(api, first)["items"] == baseline["items"]
    asyncio.run(client.http_async_client.aclose())
