from datetime import UTC, datetime, timedelta
from decimal import Decimal

from app.briefing.models import Briefing, Fact, Target, Warning, ZoneReference
from app.briefing.snapshot import Snapshot
from app.settings import briefing_reading_max_age_minutes

ALERT_TITLES = {
    "WATER_EMPTY": "В баке закончилась вода",
    "SENSOR_OFFLINE_MOISTURE": "Датчик влажности отключён",
    "SENSOR_OFFLINE_TEMP": "Датчик температуры отключён",
    "LOW_MOISTURE": "Низкая влажность почвы",
    "HIGH_TEMP": "Перегрев в зоне",
}
ALERT_CHECKS = {
    "WATER_EMPTY": "Сверьте остаток воды и последние движения в журнале.",
    "SENSOR_OFFLINE_MOISTURE": "Проверьте состояние датчика влажности в зоне.",
    "SENSOR_OFFLINE_TEMP": "Проверьте состояние датчика температуры в зоне.",
    "LOW_MOISTURE": "Сверьте показания влажности и историю полива в зоне.",
    "HIGH_TEMP": "Проверьте температуру и состояние вентиляции в зоне.",
}
SENSOR_PROBLEMS = {
    "MISSING": "Датчик влажности не настроен",
    "OFFLINE": "Датчик влажности недоступен",
    "NO_READING": "Датчик влажности ещё не прислал показания",
    "STALE": "Показания влажности устарели",
    "FUTURE": "Время показания опережает часы фермы",
    "INVALID": "Показание влажности вне допустимого диапазона",
}


def _quality(zone, clock, max_age):
    measured = zone["measured_at"]
    if zone["sensor_id"] is None:
        return "MISSING"
    if zone["sensor_status"] == "OFFLINE":
        return "OFFLINE"
    if measured is None:
        return "NO_READING"
    if measured > clock:
        return "FUTURE"
    if clock - measured > max_age:
        return "STALE"
    if not zone["value"].is_finite() or not 0 <= zone["value"] <= 100:
        return "INVALID"
    return None


def _zone_context(zone):
    return f'{zone["greenhouse"]} / {zone["name"]}'


def _zone_facts(farm_id, zone, clock, max_age, unavailable):
    zone_id = zone["id"]
    target = Target(kind="zone", farm_id=farm_id, zone_id=zone_id)
    context = _zone_context(zone)
    run = None
    if zone["run_id"] is not None:
        run = Fact(kind="irrigation", label="Последний запуск насоса", source_id=zone["run_id"], at=zone["started_at"],
                   target=target.model_copy(update={"run_id": zone["run_id"]}))
    reference = ZoneReference(name=context, zone_id=zone_id, last_irrigation=run)
    if clock is None:
        return reference, None

    problem = _quality(zone, clock, max_age)
    if problem is not None:
        explanation = SENSOR_PROBLEMS[problem]
        unavailable.append(f"{context}. Проверка влажности недоступна. {explanation}.")
        measured = zone["measured_at"]
        source = target.model_copy(update={"reading_id": zone["reading_id"]}) if measured else target
        facts = [Fact(kind="sensor", label="Состояние датчика влажности", status=explanation,
                      source_id=zone["sensor_id"], target=target)]
        if measured:
            facts.append(Fact(kind="reading_time", label="Время последнего показания", at=measured,
                              source_id=zone["reading_id"], target=source))
        return reference, Warning(
            id=f"sensor:{zone_id}", code="MOISTURE_SENSOR", priority="medium", title=f"{explanation} — {context}",
            explanation="Проверьте связь с датчиком и время последнего показания.",
            rule=f"Нужны доступный датчик, показание от 0 до 100 % и возраст не более "
                 f"{max_age // timedelta(minutes=1)} мин. по часам фермы.",
            at=measured if measured and measured <= clock else None, facts=facts, target=target,
        )

    if zone["planting_id"] is None:
        unavailable.append(f"{context}. Для сравнения с порогом нужна активная посадка.")
        return reference, None
    if zone["measured_at"] < zone["planted_at"]:
        unavailable.append(f"{context}. Показание получено до начала посадки. Сравнение с порогом недоступно.")
        return reference, None
    if zone["value"] >= zone["moisture_min"]:
        return reference, None

    reading = target.model_copy(update={"reading_id": zone["reading_id"]})
    return reference, Warning(
        id=f"moisture:{zone_id}", code="LOW_MOISTURE", priority="medium", title=f"Влажность ниже порога — {context}",
        explanation="Проверьте состояние почвы и историю полива в зоне.",
        rule="Свежая влажность строго ниже нижнего порога активной посадки.",
        at=zone["measured_at"], target=reading,
        facts=[
            Fact(kind="moisture", label="Влажность почвы", source_id=zone["reading_id"], at=zone["measured_at"],
                 value=zone["value"], unit="%", threshold=zone["moisture_min"], target=reading),
            Fact(kind="planting", label="Нижний порог посадки", source_id=zone["planting_id"],
                 value=zone["moisture_min"], unit="%", target=target),
        ],
    )


def _alert_warning(farm_id, row, zone, related, water):
    code = row["code"]
    target = Target(kind="alerts", farm_id=farm_id, zone_id=row["zone_id"], event_id=row["id"])
    fact = Fact(kind="alert", label=ALERT_TITLES[code], at=row["opened_at"], source_id=row["id"],
                status="Открыто" if row["status"] == "OPEN" else "Подтверждено", target=target)
    title = f"Активное событие — {ALERT_TITLES[code].lower()}"
    if zone:
        title += f" · {_zone_context(zone)}"
    facts = [fact]
    primary = target
    if related is not None:
        facts = [*related.facts, fact]
        primary = related.target
    if code == "WATER_EMPTY" and water is not None:
        facts.append(water)
    return Warning(
        id=f'alert:{row["id"]}', code=code, priority="high", title=title,
        explanation=ALERT_CHECKS[code], rule="В журнале фермы есть активный инцидент. Он остаётся активным до закрытия.",
        at=row["opened_at"], facts=facts, target=primary,
    )


def build_briefing(snapshot: Snapshot) -> Briefing:
    farm_id, clock = snapshot.farm_id, snapshot.simulated_at
    max_age = timedelta(minutes=briefing_reading_max_age_minutes())
    water_target = Target(kind="resources", farm_id=farm_id)
    water = None
    unavailable = []
    if snapshot.water_l is not None:
        water = Fact(kind="water", label="Остаток воды", value=snapshot.water_l, unit="л",
                     source_id=farm_id, at=clock, target=water_target)
    else:
        unavailable.append("Остаток воды недоступен. Запись об остатке отсутствует.")
    if clock is None:
        unavailable.append("Исторический режим. Модельное время недоступно, поэтому текущие условия не проверены.")
    if not snapshot.zones:
        unavailable.append("На ферме пока нет зон для проверки влажности.")

    zone_index = {zone["id"]: zone for zone in snapshot.zones}
    references = []
    zone_warnings = {}
    for zone_id, zone in zone_index.items():
        reference, warning = _zone_facts(farm_id, zone, clock, max_age, unavailable)
        references.append(reference)
        if warning:
            zone_warnings[zone_id, warning.code] = warning

    warnings = []
    if clock is not None:
        for alert in snapshot.alerts:
            zone_id = alert["zone_id"]
            related_code = "MOISTURE_SENSOR" if alert["code"] == "SENSOR_OFFLINE_MOISTURE" else alert["code"]
            related = zone_warnings.get((zone_id, related_code))
            # Only consolidate a sensor warning if it confirms the recorded outage.
            if related_code != "MOISTURE_SENSOR" or (zone_id in zone_index and zone_index[zone_id]["sensor_status"] == "OFFLINE"):
                zone_warnings.pop((zone_id, related_code), None)
            else:
                related = None
            warnings.append(_alert_warning(farm_id, alert, zone_index.get(zone_id), related, water))
        if water is not None and snapshot.water_l == Decimal(0) and not any(w.code == "WATER_EMPTY" for w in warnings):
            warnings.append(Warning(
                id=f"water:{farm_id}", code="WATER_EMPTY", priority="high", title="Бак пуст",
                explanation="Проверьте остаток воды перед следующим запуском полива.",
                rule="В учёте фермы подтверждён нулевой остаток воды.", at=clock, facts=[water], target=water_target,
            ))
    warnings.extend(zone_warnings.values())
    # Stable ID breaks ties independently of SQL row order; undated evidence goes last within its priority.
    warnings.sort(key=lambda warning: (int(warning.id.split(":")[1]), warning.id))
    warnings.sort(key=lambda warning: warning.at or datetime.min.replace(tzinfo=UTC), reverse=True)
    warnings.sort(key=lambda warning: warning.priority == "medium")

    archive_times = [snapshot.last_activity, *(zone[field] for zone in snapshot.zones
                                              for field in ("measured_at", "started_at"))]
    data_as_of = clock or max((at for at in archive_times if at is not None), default=None)
    has_evidence = water is not None or bool(warnings) or any(at is not None for at in archive_times)
    return Briefing(
        farm_id=farm_id, farm_name=snapshot.name, generated_at=datetime.now(UTC), data_as_of=data_as_of,
        time_mode="simulation" if clock else "historical", explanation_source="template",
        items=warnings[:5], water=water, zones=references,
        completeness="none" if not has_evidence else "partial" if unavailable else "complete", unavailable=unavailable,
    )
