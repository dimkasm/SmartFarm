"""SIM: regressions using operator actions on the unmodified demo seed."""

from uuid import uuid4

from app.db import connect
from simulation.tick import tick


def _step(api):
    assert api.post("/api/v1/simulation/step", json={}).status_code == 202
    with connect() as db:
        assert tick(db)


def test_refill_does_not_restart_other_manual_pumps(api):
    """E07/E08: depletion is a farm-wide stop, not just a stop for the last zone."""
    for pump_id in (1, 3, 5):
        path = f"/api/v1/equipment/{pump_id}"
        assert api.patch(f"{path}/mode", json={"mode": "MANUAL"}).status_code == 200
        assert api.post(f"{path}/command", json={"command": "ON"}).json()["is_on"]

    for _ in range(12):  # Three pumps × 5 L per step × 12 steps = 180 L.
        _step(api)
    empty = api.get("/api/v1/dashboard").json()
    assert empty["resources"]["water_l"] == 0
    pumps = [unit for zone in empty["zones"] for unit in zone["equipment"] if unit["kind"] == "PUMP"]
    assert len(pumps) == 4
    assert not any(unit["is_on"] or unit["manual_requested"] for unit in pumps)

    refill = {"operation_key": str(uuid4()), "quantity_l": 50}
    assert api.post("/api/v1/resources/water/refill", json=refill).json()["water_l"] == 50
    _step(api)
    assert api.get("/api/v1/resources").json()["water_l"] == 50
