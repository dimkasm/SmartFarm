def safety_reason(equipment, planting, sensor_ok, water):
    if planting is None:
        return "NO_PLANTING"
    if not sensor_ok:
        return "SENSOR_OFFLINE"
    if equipment["kind"] == "PUMP" and water <= 0:
        return "WATER_EMPTY"
    return None


def target_reached(kind, value, planting):
    if kind == "PUMP":
        return value >= planting["moisture_target"]
    return value <= planting["temp_target"]


def should_run(equipment, value, planting):
    if equipment["mode"] == "MANUAL":
        return equipment["manual_requested"]
    kind = equipment["kind"]
    if target_reached(kind, value, planting):
        return False
    if kind == "PUMP":
        return value <= planting["moisture_min"] or equipment["is_on"]
    return value >= planting["temp_max"] or equipment["is_on"]
