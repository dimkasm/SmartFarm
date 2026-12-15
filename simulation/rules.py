from decimal import Decimal


def as_decimal(value):
    """Compare rounded model floats with SQL NUMERIC using their decimal values."""
    return value if isinstance(value, Decimal) else Decimal(str(value))


def safety_reason(equipment, planting, sensor_ok, water):
    if planting is None:
        return "NO_PLANTING"
    if not sensor_ok:
        return "SENSOR_OFFLINE"
    if equipment["kind"] == "PUMP" and water <= 0:
        return "WATER_EMPTY"
    return None


def target_reached(kind, value, planting):
    value = as_decimal(value)
    if kind == "PUMP":
        return value >= as_decimal(planting["moisture_target"])
    return value <= as_decimal(planting["temp_target"])


def should_run(equipment, value, planting):
    if equipment["mode"] == "MANUAL":
        return equipment["manual_requested"]
    kind = equipment["kind"]
    value = as_decimal(value)
    if target_reached(kind, value, planting):
        return False
    if kind == "PUMP":
        return value <= as_decimal(planting["moisture_min"]) or equipment["is_on"]
    return value >= as_decimal(planting["temp_max"]) or equipment["is_on"]
