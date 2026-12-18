from decimal import Decimal

import pytest

from simulation.rules import safety_reason, should_run, target_reached

# The model supplies rounded floats. PostgreSQL supplies NUMERIC thresholds as Decimal.
PROFILE = {
    "moisture_min": Decimal("55.1000"),
    "moisture_target": Decimal("65.1000"),
    "temp_max": Decimal("28.2000"),
    "temp_target": Decimal("25.1000"),
}


@pytest.mark.parametrize(("kind", "value", "was_on", "expected"), [
    ("PUMP", 55.1, False, True),
    ("PUMP", 55.1001, False, False),
    ("PUMP", 55.1001, True, True),
    ("PUMP", 65.0999, True, True),
    ("PUMP", 65.1, True, False),
    ("FAN", 28.2, False, True),
    ("FAN", 28.1999, False, False),
    ("FAN", 28.1999, True, True),
    ("FAN", 25.1001, True, True),
    ("FAN", 25.1, True, False),
])
def test_auto_inclusive_edges_and_hysteresis(kind, value, was_on, expected):
    unit = {"kind": kind, "mode": "AUTO", "is_on": was_on}
    assert should_run(unit, value, PROFILE) is expected


def test_post_step_target_uses_the_same_inclusive_boundaries():
    assert target_reached("PUMP", 65.1, PROFILE)
    assert target_reached("FAN", 25.1, PROFILE)
    assert not target_reached("PUMP", 65.0999, PROFILE)
    assert not target_reached("FAN", 25.1001, PROFILE)


@pytest.mark.parametrize(("kind", "planting", "online", "water", "reason"), [
    ("PUMP", None, False, 0, "NO_PLANTING"),
    ("PUMP", PROFILE, False, 0, "SENSOR_OFFLINE"),
    ("PUMP", PROFILE, True, 0, "WATER_EMPTY"),
    ("PUMP", PROFILE, True, Decimal("0.0001"), None),
    ("FAN", None, True, 1, "NO_PLANTING"),
    ("FAN", PROFILE, False, 1, "SENSOR_OFFLINE"),
    ("FAN", PROFILE, True, 0, None),
])
def test_safety_precedes_auto_and_manual(kind, planting, online, water, reason):
    for mode in ("AUTO", "MANUAL"):
        unit = {"mode": mode, "kind": kind, "manual_requested": mode == "MANUAL"}
        assert safety_reason(unit, planting, online, water) == reason


@pytest.mark.parametrize("kind", ["PUMP", "FAN"])
def test_manual_uses_request_instead_of_thresholds(kind):
    unit = {"kind": kind, "mode": "MANUAL", "manual_requested": True}
    assert should_run(unit, 70 if kind == "PUMP" else 20, PROFILE)
    unit["manual_requested"] = False
    assert not should_run(unit, 35, PROFILE)
