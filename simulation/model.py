from math import pi, sin
from random import Random

STEP_MINUTES = 5


def zone_rng(seed, tick_no, zone_id):
    """Recreate one zone’s noise stream independently of processing order and retries."""
    return Random(f"{seed}:{tick_no}:{zone_id}")


def clamp(value, lower, upper):
    return min(upper, max(lower, value))


def apply_scenario(temperature, moisture, scenario, previous, planting):
    if scenario == previous or planting is None:
        return temperature, moisture
    if scenario == "DRY":
        moisture = max(0, min(moisture, float(planting["moisture_min"]) - 5))
    if scenario == "HOT":
        temperature = min(60, max(temperature, float(planting["temp_max"]) + 3))
    return temperature, moisture


def step_zone(temperature, moisture, water, fan_running, scenario, at, rng: Random):
    hours = STEP_MINUTES / 60
    hour = at.hour + at.minute / 60
    outdoor = 24 + 6 * sin(2 * pi * (hour - 8) / 24)
    if scenario == "HOT":
        outdoor += 10
    passive = 0.2 * (outdoor - temperature) * hours
    cooling = 12 * hours if fan_running else 0
    evaporation = (1 + 0.1 * max(temperature - 20, 0)) * hours
    if scenario == "DRY":
        evaporation *= 4
    next_temperature = clamp(temperature + passive - cooling + rng.uniform(-0.02, 0.02), -20, 60)
    next_moisture = clamp(moisture - evaporation + 0.8 * water + rng.uniform(-0.02, 0.02), 0, 100)
    return round(next_temperature, 4), round(next_moisture, 4)
