import asyncio
import json
import logging
import os
from functools import lru_cache
from typing import TypedDict

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from langgraph.graph import END, START, StateGraph
from langsmith import tracing_context

from app.briefing.models import Briefing, Warning
from app.briefing.rules import build_briefing
from app.briefing.snapshot import Snapshot

POLZA_URL = "https://polza.ai/api/v1/"
POLZA_MODEL = "deepseek/deepseek-v4.1-flash-1214"
MODEL_TIMEOUT = 6
logger = logging.getLogger(__name__)

ALTERNATIVES = {
    "WATER_EMPTY": "Сопоставьте показание бака с журналом пополнений и расхода воды.",
    "SENSOR_OFFLINE_MOISTURE": "Начните с проверки связи с датчиком влажности.",
    "SENSOR_OFFLINE_TEMP": "Начните с проверки связи с датчиком температуры.",
    "LOW_MOISTURE": "Сверьте последнее измерение влажности с порогом посадки и проверьте полив.",
    "HIGH_TEMP": "Начните с проверки показания температуры и вентилятора в зоне.",
    "MOISTURE_SENSOR": "Уточните состояние датчика и проверьте, когда он в последний раз передавал данные.",
}


class BriefingState(TypedDict, total=False):
    snapshot: Snapshot
    briefing: Briefing


@lru_cache(maxsize=1)
def polza_client(api_key: str) -> ChatOpenAI:
    return ChatOpenAI(
        model=POLZA_MODEL, base_url=POLZA_URL, api_key=api_key, use_responses_api=False,
        max_retries=0, timeout=MODEL_TIMEOUT, max_tokens=1024, cache=False,
    )


def _apply_rules(state: BriefingState):
    return {"briefing": build_briefing(state["snapshot"])}


def _choices(item: Warning, irrigated: bool) -> list[str]:
    variants = [item.explanation, ALTERNATIVES[item.code]]
    if item.code == "LOW_MOISTURE" and irrigated and any(f.kind == "moisture" for f in item.facts):
        variants.append("Сопоставьте свежее показание влажности со временем подтверждённого запуска насоса.")
    return variants


def _parse_selection(content, choices):
    # Accept only indexes into server-owned text. No generated claims or links can reach the operator.
    if not isinstance(content, str) or len(content) > 512:
        raise ValueError("Invalid selection")
    selection = json.loads(content)
    if not isinstance(selection, list) or len(selection) != len(choices):
        raise ValueError("Invalid selection")
    if any(type(index) is not int or not 0 <= index < len(variants) for index, variants in zip(selection, choices)):
        raise ValueError("Invalid selection")
    return selection


async def _explain(state: BriefingState):
    briefing = state["briefing"]
    api_key = os.environ.get("POLZA_API_KEY", "").strip()
    if not api_key or not briefing.items:
        return {}
    irrigation = {zone.zone_id: zone.last_irrigation for zone in briefing.zones}
    payload = []
    for item in briefing.items:
        run = irrigation.get(item.target.zone_id) if item.code == "LOW_MOISTURE" else None
        facts = [*item.facts, run] if run else item.facts
        payload.append({
            "code": item.code, "priority": item.priority,
            "facts": [
                fact.model_dump(mode="json", include={"kind", "at", "value", "unit", "threshold"}, exclude_none=True)
                for fact in facts
            ],
            "options": _choices(item, run is not None),
        })
    choices = [item["options"] for item in payload]
    messages = [
        SystemMessage(content=(
            "Выбери наиболее уместную формулировку проверки для каждого предупреждения SmartFarm. "
            "Индексы вариантов начинаются с нуля. Верни только JSON-массив индексов, по одному на "
            "предупреждение в исходном порядке. Если подтверждён запуск полива, можно предложить "
            "сопоставить время запуска и замера. При наличии только события выбери проверку источника события."
        )),
        HumanMessage(content=json.dumps(payload, ensure_ascii=False)),
    ]
    try:
        response = await asyncio.wait_for(polza_client(api_key).ainvoke(messages), timeout=MODEL_TIMEOUT)
        selection = _parse_selection(response.content, choices)
    except Exception as exc:
        # Isolate all provider and response-parsing failures. Do not log prompts or upstream error bodies.
        logger.warning("Farm briefing used template explanations (%s)", type(exc).__name__)
        return {}
    return {"briefing": briefing.model_copy(update={
        "explanation_source": "model",
        "items": [item.model_copy(update={"explanation": options[index]})
                  for item, options, index in zip(briefing.items, choices, selection)],
    })}


graph = (
    StateGraph(BriefingState)
    .add_node("apply_rules", _apply_rules)
    .add_node("explain", _explain)
    .add_edge(START, "apply_rules")
    .add_edge("apply_rules", "explain")
    .add_edge("explain", END)
    .compile()
)


async def generate_briefing(snapshot: Snapshot) -> Briefing:
    with tracing_context(enabled=False):
        state = await graph.ainvoke({"snapshot": snapshot})
    return state["briefing"]
