"""E08–E12: authenticated HTTP on the isolated, migrated PostgreSQL fixture."""
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from decimal import Decimal
from threading import Barrier
from uuid import uuid4

from app.db import connect
from simulation.tick import tick

START = "2026-01-01T08:00:00Z"
PERIOD = {"from": START, "to": "2026-01-01T08:05:00Z"}
REFILL = "/resources/water/refill"
LEDGER = "/resources/movements"


def request(api, method, path, status=200, **kwargs):
    response = api.request(method, f"/api/v1{path}", **kwargs)
    assert response.status_code == status, (path, response.text)
    return json.loads(response.content, parse_float=Decimal)


def test_refill_retry_uses_current_balance_and_paged_ledger(api):
    payload = {"operation_key": str(uuid4()), "quantity_l": 0.0001}
    first = request(api, "POST", REFILL, json=payload)
    assert first["water_l"] == Decimal("180.0001")
    other = request(api, "POST", REFILL, json={"operation_key": str(uuid4()), "quantity_l": 7})
    replay = request(api, "POST", REFILL, json=payload)
    assert replay == {"movement_id": first["movement_id"], "quantity_l": Decimal("0.0001"),
                      "water_l": Decimal("187.0001")}
    error = request(api, "POST", REFILL, 409, json={**payload, "quantity_l": 1})
    assert error["error"]["code"] == "IDEMPOTENCY_CONFLICT"
    assert request(api, "GET", "/resources")["water_l"] == replay["water_l"]

    # All three rows have the same model time. A page must keep the id tie-breaker.
    params = {**PERIOD, "kind": "WATER_L", "limit": 1}
    page = request(api, "GET", LEDGER, params=params)
    assert page["total"] == 3 and page["items"][0]["id"] == other["movement_id"]
    second = request(api, "GET", LEDGER, params={**params, "offset": 1})
    movement, = second["items"]
    assert second["total"] == 3 and movement["id"] == first["movement_id"]
    assert movement["operation_key"] == payload["operation_key"]
    assert movement["run_id"] is None and movement["zone_id"] is None
    assert request(api, "GET", LEDGER, params={**params, "offset": 3}) == {"items": [], "total": 3}
    for empty in ({**PERIOD, "kind": "ENERGY_KWH"}, {"from": "2026-01-01T07:00Z", "to": START}):
        assert request(api, "GET", LEDGER, params=empty) == {"items": [], "total": 0}


def test_bad_refill_does_not_change_water_or_ledger(api):
    payload = {"operation_key": str(uuid4()), "quantity_l": 5}
    for patch in ({"quantity_l": 0}, {"quantity_l": -1}, {"quantity_l": "5"}, {"quantity_l": True},
                  {"quantity_l": 0.00001}, {"operation_key": "not-a-uuid"}, {"farm_id": 1},
                  {"quantity_l": 9999999999.9999}):  # Valid amount, but overflows the balance in PostgreSQL.
        error = request(api, "POST", REFILL, 422, json={**payload, **patch})
        assert error["error"]["code"] == "VALIDATION_ERROR"
    assert request(api, "GET", "/resources")["water_l"] == 180
    assert request(api, "GET", LEDGER, params=PERIOD)["total"] == 1


def test_missing_balance_fails_closed_even_on_replay(api):
    original = {"operation_key": str(uuid4()), "quantity_l": 1}
    request(api, "POST", REFILL, json=original)
    with connect() as db:
        db.execute("DELETE FROM resource_balances")
    error = request(api, "GET", "/resources", 503)
    assert error["error"]["code"] == "DB_UNAVAILABLE"
    for payload in (original, {**original, "operation_key": str(uuid4())}):
        error = request(api, "POST", REFILL, 503, json=payload)
        assert error["error"]["code"] == "DB_UNAVAILABLE"
    assert request(api, "GET", LEDGER, params=PERIOD)["total"] == 2


def test_alert_filters_ack_and_pagination(api):
    with connect() as db:
        db.execute("""
            INSERT INTO alerts (farm_id, zone_id, code, severity, status, opened_at, resolved_at) VALUES
              (1, 1, 'LOW_MOISTURE', 'WARNING', 'RESOLVED', '2026-01-01T07:00Z', '2026-01-01T07:15Z'),
              (1, 1, 'LOW_MOISTURE', 'WARNING', 'OPEN', '2026-01-01T07:30Z', NULL),
              (1, NULL, 'WATER_EMPTY', 'CRITICAL', 'OPEN', '2026-01-01T07:30Z', NULL),
              (1, 2, 'SENSOR_OFFLINE_MOISTURE', 'CRITICAL', 'OPEN', '2026-01-01T07:30Z', NULL)
            """)
    active = request(api, "GET", "/alerts", params={"limit": 1})
    assert active["total"] == 3 and active["items"][0]["zone_id"] == 2
    farm = request(api, "GET", "/alerts", params={"zone_id": "farm", "severity": "CRITICAL"})
    assert farm["total"] == 1 and farm["items"][0]["zone_id"] is None
    filters = {"zone_id": 1, "severity": "WARNING"}
    incident, = request(api, "GET", "/alerts", params=filters)["items"]
    path = f'/alerts/{incident["id"]}/ack'
    ack = request(api, "POST", path, json={})
    assert ack["status"] == "ACKNOWLEDGED" and ack["resolved_at"] is None
    assert request(api, "POST", path, json={}) == ack
    assert request(api, "GET", "/alerts", params=filters) == {"items": [ack], "total": 1}
    assert request(api, "GET", "/dashboard")["active_alert_count"] == 3
    history = request(api, "GET", "/alerts", params={**filters, "active_only": False, "limit": 1, "offset": 1})
    closed, = history["items"]
    assert history["total"] == 2 and closed["status"] == "RESOLVED"
    error = request(api, "POST", f'/alerts/{closed["id"]}/ack', 409, json={})
    assert error["error"]["code"] == "INVALID_STATE"
    assert request(api, "POST", "/alerts/999/ack", 404, json={})["error"]["code"] == "NOT_FOUND"


def test_invalid_filters_and_non_iso_times(api):
    for path in (LEDGER, "/reports/zones", "/reports/plantings", "/zones/1/readings"):
        for bad in ("1767254400", "2026-01-01T08:00", "0001-01-01T00:00:00+03:00", PERIOD["to"]):
            error = request(api, "GET", path, 422, params={**PERIOD, "from": bad})
            assert error["error"]["code"] == "VALIDATION_ERROR"
    for path, params in (
        ("/alerts", {"zone_id": 0}), ("/alerts", {"severity": "LOW"}), ("/alerts", {"offset": -1}),
        (LEDGER, {**PERIOD, "limit": 1001}), (LEDGER, {**PERIOD, "kind": "GAS"}),
        ("/reports/zones", {**PERIOD, "zone_id": -1}), ("/reports/plantings", {**PERIOD, "zone_id": 2**63}),
    ):
        assert request(api, "GET", path, 422, params=params)["error"]["code"] == "VALIDATION_ERROR"


def test_reports_are_utc_numeric_and_half_open(api):
    request(api, "POST", "/simulation/step", 202, json={})
    with connect() as db:
        assert tick(db)
    # Harvest and second readings land at 08:05, the excluded end of the report.
    request(api, "POST", "/plantings/1/harvests", 201, json={"total_kg": 1.125, "waste_kg": 0.125})
    params = {"from": "2026-01-01T11:00:00+03:00", "to": "2026-01-01T11:05:00+03:00", "zone_id": 1}
    report = request(api, "GET", "/reports/zones", params=params)
    for field in ("from", "to"):
        value = datetime.fromisoformat(report[field])
        assert value.utcoffset() == timedelta(0) and value == datetime.fromisoformat(PERIOD[field])
    zone, = report["items"]
    assert zone == {"zone_id": 1, "zone_name": "A", **report["totals"]}
    assert report["totals"] == {
        "water_l": 5, "energy_kwh": Decimal("0.025"), "resource_cost": Decimal("0.625"),
        "pump_runtime_min": 5, "fan_runtime_min": 0, "good_kg": 0, "waste_kg": 0,
        "readings_count": 2, "out_of_range_count": 1, "out_of_range_pct": 50,
    }
    cycle, = request(api, "GET", "/reports/plantings", params=params)["items"]
    assert cycle["good_kg"] == 1 and cycle["waste_kg"] == Decimal("0.125")
    assert cycle["completion_pct"] == Decimal("0.6667") and cycle["finished_at"] is None
    unknown = {**params, "zone_id": 999}
    empty = request(api, "GET", "/reports/zones", params=unknown)
    assert empty["items"] == [] and empty["totals"]["out_of_range_pct"] is None
    assert all(value == 0 for key, value in empty["totals"].items() if key != "out_of_range_pct")
    assert request(api, "GET", "/reports/plantings", params=unknown) == {"items": []}


def test_worker_and_refill_serialize_without_lost_water(api):
    def advance(start):
        with connect() as db:
            start.wait()
            assert tick(db)

    with ThreadPoolExecutor(max_workers=1) as pool:
        for _ in range(20):
            request(api, "POST", "/simulation/step", 202, json={})
            start = Barrier(2, timeout=10)
            worker = pool.submit(advance, start)
            start.wait()
            request(api, "POST", REFILL, json={"operation_key": str(uuid4()), "quantity_l": 1})
            worker.result(timeout=20)
    assert request(api, "GET", "/simulation")["tick_no"] == 20
    with connect() as db:
        row = db.execute("""
            SELECT count(*) FILTER (WHERE direction = 'REFILL') AS refills,
                   sum(quantity) FILTER (WHERE direction = 'USE') AS used
            FROM resource_movements WHERE kind = 'WATER_L'
            """).fetchone()
    assert row["refills"] == 21  # seed + 20 separate UUIDs
    assert request(api, "GET", "/resources")["water_l"] == 180 + 20 - row["used"]


def test_zone_report_requires_model_clock_for_open_runs(api):
    request(api, "POST", "/simulation/step", 202, json={})
    with connect() as db:
        assert tick(db)
    params = {**PERIOD, "zone_id": 1}
    totals = request(api, "GET", "/reports/zones", params=params)["totals"]
    assert totals["water_l"] == 5 and totals["pump_runtime_min"] == 5
    with connect() as db:
        db.execute("DELETE FROM simulation_state")
    error = request(api, "GET", "/reports/zones", 503, params=params)
    assert error["error"]["code"] == "DB_UNAVAILABLE"
