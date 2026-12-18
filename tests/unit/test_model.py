from datetime import UTC, datetime

import pytest

from simulation.model import apply_scenario, step_zone, zone_rng

START = datetime(2026, 1, 1, 8, tzinfo=UTC)


class NoNoise:
    def uniform(self, low, high):
        assert (low, high) == (-0.02, 0.02)
        return 0.0


def test_replay_is_keyed_by_seed_tick_and_zone():
    def simulate(seed, tick, zone):
        return step_zone(26, 35, 5, False, "NORMAL", START, zone_rng(seed, tick, zone))

    first = simulate(42, 1, 1)
    assert first == (25.9694, 38.8787)
    assert simulate(42, 2, 1) != first
    assert simulate(42, 1, 2) != first
    assert simulate(43, 1, 1) != first
    assert simulate(42, 1, 1) == first


@pytest.mark.parametrize(("litres", "fan", "scenario", "expected"), [
    (0, False, "NORMAL", (24, 59.8833)),
    (3, False, "NORMAL", (24, 62.2833)),
    (5, False, "NORMAL", (24, 63.8833)),
    (0, True, "NORMAL", (23, 59.8833)),
    (0, False, "DRY", (24, 59.5333)),
    (0, False, "HOT", (24.1667, 59.8833)),
    (0, False, "SENSOR_OFFLINE", (24, 59.8833)),
])
def test_one_five_minute_interval(litres, fan, scenario, expected):
    # At 08:00 outside is 24°C. Base loss is 1.4/12; each actual litre adds 0.8.
    assert step_zone(24, 60, litres, fan, scenario, START, NoNoise()) == expected


def test_day_cycle_and_physical_limits():
    # The daily maximum outside is 30°C at 14:00 UTC.
    assert step_zone(24, 99, 5, False, "NORMAL", START.replace(hour=14), NoNoise()) == (24.1, 100)
    assert step_zone(-20, 0, 0, True, "NORMAL", START, NoNoise()) == (-20, 0)
    assert apply_scenario(25, 30, "HOT", "NORMAL", {"temp_max": 59}) == (60, 30)
    assert apply_scenario(25, 30, "DRY", "NORMAL", {"moisture_min": 3}) == (25, 0)


@pytest.mark.parametrize(("scenario", "expected"), [("DRY", (24, 50)), ("HOT", (31, 65))])
def test_scenario_disturbance_only_on_entry_with_active_planting(scenario, expected):
    profile = {"moisture_min": 55, "temp_max": 28}
    assert apply_scenario(24, 65, scenario, "NORMAL", profile) == expected
    assert apply_scenario(24, 65, scenario, scenario, profile) == (24, 65)
    assert apply_scenario(24, 65, scenario, "NORMAL", None) == (24, 65)
    assert apply_scenario(24, 65, "NORMAL", scenario, profile) == (24, 65)
