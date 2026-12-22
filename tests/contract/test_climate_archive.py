from pathlib import Path

from app.db import connect

PATH = "/api/v1/reports/climate-archive"
PERIOD = {"source": "archive_fixture", "from": "2025-01-01T23:50", "to": "2025-01-02T03:00", "bucket": "hour"}


def test_climate_archive(api):
    with connect() as db:
        db.execute((Path(__file__).parents[1] / "sql/climate_archive_fixture.sql").read_text())
        clocks = db.execute("SELECT * FROM simulation_state ORDER BY farm_id").fetchall()
    result = api.get(PATH, params=PERIOD)
    assert result.status_code == 200, result.text
    report = result.json()
    assert report["timezone"] is None and report["from"] == "2025-01-01T23:50:00"
    assert report["rows_count"] == 4 and len(report["metrics"]) == 13
    assert report["metrics"]["air_temperature_0_c"] == {
        "unit": "°C", "min": 20, "avg": 25, "max": 30, "observations": 2, "missing": 2, "coverage_pct": 50,
    }
    assert report["metrics"]["air_temperature_1_c"]["avg"] == 100
    assert report["metrics"]["wet_bulb_temperature_1_c"]["coverage_pct"] == 0
    points = report["series"]["circulation_fan_signal"]
    assert [p["avg"] for p in points] == [0.25, 1, None]
    assert points[2]["bucket_start"] == "2025-01-02T02:00:00"
    daily = api.get(PATH, params={**PERIOD, "bucket": "day"}).json()
    assert len(daily["series"]["air_temperature_1_c"]) == 2
    assert daily["metrics"] == report["metrics"]
    empty = api.get(PATH, params={**PERIOD, "to": PERIOD["from"]}).json()
    assert empty["first_reading"] and empty["rows_count"] == 0
    assert all(not points for points in empty["series"].values())
    assert all(m["coverage_pct"] is None for m in empty["metrics"].values())
    with connect() as db:
        assert db.execute("SELECT * FROM simulation_state ORDER BY farm_id").fetchall() == clocks


def test_climate_validation(api, monkeypatch, tmp_path):
    for changes in ({"from": "2025-02-29T12:00"}, {"to": "2024-01-01T00:00"}, {"bucket": "minute"},
                    {"from": PERIOD["from"] + "Z"}, {"to": PERIOD["to"] + "+02:00"},
                    {"to": "2025-02-12T15:01"}, {"from": "1000"}):
        response = api.get(PATH, params={**PERIOD, **changes})
        assert response.status_code == 422 and response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert api.get(PATH, params=PERIOD).status_code == 404
    params = {**PERIOD, "source": "cartagena_comp0", "to": "2025-02-12T15:00"}
    assert api.get(PATH, params=params).json()["first_reading"] is None
    monkeypatch.setenv("DATABASE_URL", f"host={tmp_path} dbname=not_running")
    assert api.get(PATH, params=params).status_code == 503
