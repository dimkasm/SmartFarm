from dataclasses import dataclass

from app.api.monitoring import is_stale
from app.assistant.actions import alert_target
from app.assistant.models import ClimateFilter, QuestionTopic
from app.briefing.models import Fact, Target
from app.briefing.rules import ALERT_TITLES, build_briefing
from app.briefing.snapshot import Snapshot, load_snapshot
from app.db import connect


@dataclass(frozen=True)
class Readout:
    summary: str
    facts: list[Fact]


def _read_water(snapshot: Snapshot) -> Readout:
    if snapshot.water_l is None:
        return Readout("Данных об остатке воды пока нет.", [])
    label = "Остаток воды" if snapshot.simulated_at else "Последний сохранённый остаток воды"
    fact = Fact(kind="water", label=label, value=snapshot.water_l, unit="л", at=snapshot.simulated_at,
                source_id=snapshot.farm_id, target=Target(kind="resources", farm_id=snapshot.farm_id))
    return Readout("Остаток воды взят из учёта выбранной фермы.", [fact])


def _read_events(snapshot: Snapshot) -> Readout:
    rows = sorted(snapshot.alerts, key=lambda row: (row["opened_at"], row["id"]), reverse=True)
    if not rows:
        return Readout("Активных событий нет.", [])
    facts = [
        Fact(kind=f'alert:{row["code"]}', label=ALERT_TITLES[row["code"]],
             status="Открыто" if row["status"] == "OPEN" else "Подтверждено",
             at=row["opened_at"], source_id=row["id"], target=alert_target(snapshot.farm_id, row))
        for row in rows[:8]
    ]
    return Readout("Открытые и подтверждённые события фермы.", facts)


def _read_overview(snapshot: Snapshot) -> Readout:
    briefing = build_briefing(snapshot)
    items = briefing.items
    if not items:
        note = ("Текущее состояние оценить нельзя. Данные неполные."
                if briefing.completeness != "complete" else "По доступным данным предупреждений нет.")
        return Readout(note, [briefing.water] if briefing.water else [])
    return Readout("В первую очередь проверьте предупреждения из сводки.", [
        fact for item in items for fact in item.facts[:2]
    ])


def _sensor_fact(snapshot, target, sensor, zone_name, label, unit, threshold):
    reading = sensor and sensor["reading_id"]
    if reading:
        target = target.model_copy(update={"reading_id": reading})
    fresh = snapshot.simulated_at is not None and not is_stale(sensor, snapshot.simulated_at)
    value = sensor["value"] if fresh else None
    return Fact(kind="temperature" if unit == "°C" else "moisture", label=f"{zone_name} · {label}",
                status=None if fresh else "Актуального показания нет",
                at=sensor["measured_at"] if sensor else None, source_id=reading, value=value,
                unit=unit if fresh else None, threshold=threshold if fresh else None, target=target)


def _read_climate(snapshot: Snapshot, query: str | None) -> Readout:
    zones = [
        (zone, f'{zone["greenhouse"]} / {zone["name"]}') for zone in snapshot.zones
        if not query or query == str(zone["id"]) or query.casefold() in f'{zone["greenhouse"]} / {zone["name"]}'.casefold()
    ]
    if not zones:
        return Readout("В выбранной ферме подходящие зоны не найдены.", [])
    facts = []
    for zone, name in zones[:5]:
        target = Target(kind="zone", farm_id=snapshot.farm_id, zone_id=zone["id"])
        moisture = {**zone, "status": zone["sensor_status"]} if zone["sensor_id"] is not None else None
        facts.append(_sensor_fact(snapshot, target, moisture, name, "Влажность", "%", zone["moisture_min"]))
        facts.append(_sensor_fact(snapshot, target, snapshot.temperature.get(zone["id"]), name, "Температура", "°C", None))
        if zone["run_id"] is not None:
            facts.append(Fact(kind="irrigation", label=f"{name} · Последний запуск насоса", at=zone["started_at"],
                              source_id=zone["run_id"], target=target.model_copy(update={"run_id": zone["run_id"]})))
    note = "Показания датчиков выбранной фермы."
    if len(zones) > 5:
        note += " Уточните название зоны, чтобы сузить подборку."
    return Readout(note, facts)


def _read_zone_details(farm_id: int, zone_id: int) -> list[Fact]:
    with connect(snapshot=True) as db:
        rows = db.execute("""
            SELECT z.name, g.name AS greenhouse_name, zs.scenario,
                   p.id AS planting_id, p.planted_at, c.name AS crop_name,
                   e.id AS equipment_id, e.kind, e.mode, e.manual_requested, e.is_on, e.run_id,
                   r.started_at
            FROM zones z JOIN greenhouses g ON g.id = z.greenhouse_id
            JOIN zone_state zs ON zs.zone_id = z.id
            LEFT JOIN plantings p ON p.zone_id = z.id AND p.status = 'ACTIVE'
            LEFT JOIN crops c ON c.id = p.crop_id
            LEFT JOIN v_equipment e ON e.zone_id = z.id
            LEFT JOIN equipment_runs r ON r.id = e.run_id
            WHERE g.farm_id = %s AND z.id = %s
            ORDER BY e.id
            """, (farm_id, zone_id)).fetchall()
    if not rows:
        return []

    first = rows[0]
    name = f'{first["greenhouse_name"]} / {first["name"]}'
    target = Target(kind="zone", farm_id=farm_id, zone_id=zone_id)
    facts = [Fact(kind="scenario", label=f"{name} · Сценарий", status=first["scenario"], target=target)]
    if first["planting_id"] is None:
        facts.append(Fact(kind="planting", label=f"{name} · Активная посадка",
                          status="Нет активной посадки", target=target))
    else:
        facts.append(Fact(kind="planting", label=f"{name} · Посадка: {first['crop_name']}",
                          source_id=first["planting_id"], at=first["planted_at"], status="Активна", target=target))

    equipment_facts: dict[int, Fact] = {}
    for row in rows:
        if row["equipment_id"] is None or row["equipment_id"] in equipment_facts:
            continue
        label = "Насос" if row["kind"] == "PUMP" else "Вентилятор"
        state = "включено" if row["is_on"] else "выключено"
        details = [f"Режим {row['mode']}", state]
        if row["manual_requested"]:
            details.append("ручная команда активна")
        equipment_target = target.model_copy(update={
            "run_id": row["run_id"] if row["kind"] == "PUMP" else None,
        })
        equipment_facts[row["equipment_id"]] = Fact(
            kind="equipment", label=f"{name} · {label}", source_id=row["equipment_id"],
            at=row["started_at"], status="; ".join(details), target=equipment_target,
        )
    facts.extend(equipment_facts.values())
    return facts


TOPICS = {
    "read_overview": "Прочитать приоритетные предупреждения фермы.",
    "read_water": "Прочитать остаток воды в баке.",
    "read_events": "Прочитать активные события, их коды, статусы и идентификаторы.",
    "read_climate": "Прочитать температуру, влажность и время полива. Поле zone задаёт ID или часть названия зоны или теплицы.",
}


def local_topics(question: str) -> list[tuple[QuestionTopic, str | None]]:
    phrase = question.casefold()
    topics: list[tuple[QuestionTopic, str | None]] = []
    if any(word in phrase for word in ("бак", "литр", "вод", "пополн")):
        topics.append(("read_water", None))
    if any(word in phrase for word in ("зон", "полив", "температур", "влажност", "климат", "датчик")):
        topics.append(("read_climate", None))
    if any(word in phrase for word in ("событ", "авари", "инцидент", "тревог")):
        topics.append(("read_events", None))
    return topics or [("read_overview", None)]


def validate_tool(name, arguments) -> tuple[QuestionTopic, str | None]:
    if name not in TOPICS:
        raise ValueError("Unknown observation tool")
    if name == "read_climate":
        return name, ClimateFilter.model_validate(arguments).zone
    if arguments:
        raise ValueError("Unexpected observation arguments")
    return name, None


def observe(farm_id: int, tools: list[tuple[QuestionTopic, str | None]], *, zone_id: int | None = None) -> list[Readout]:
    snapshot = load_snapshot(
        farm_id, include_temperature=zone_id is not None or any(name == "read_climate" for name, _ in tools),
    )
    if zone_id is not None:
        climate = _read_climate(snapshot, str(zone_id))
        return [Readout("Показания и состояние выбранной зоны.",
                        climate.facts + _read_zone_details(farm_id, zone_id))]
    readers = {"read_overview": _read_overview, "read_water": _read_water, "read_events": _read_events}
    return [_read_climate(snapshot, zone) if name == "read_climate" else readers[name](snapshot) for name, zone in tools]
