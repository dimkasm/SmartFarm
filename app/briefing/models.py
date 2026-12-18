from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel


class Target(BaseModel):
    kind: Literal["zone", "alerts", "resources", "dashboard"]
    farm_id: int
    zone_id: int | None = None
    event_id: int | None = None
    reading_id: int | None = None
    run_id: int | None = None


class Fact(BaseModel):
    kind: str
    label: str
    source_id: int | None = None
    at: datetime | None = None
    value: Decimal | None = None
    unit: Literal["%", "л", "°C"] | None = None
    threshold: Decimal | None = None
    status: str | None = None
    target: Target


class Warning(BaseModel):
    id: str
    code: str
    priority: Literal["high", "medium"]
    title: str
    explanation: str
    rule: str
    at: datetime | None
    facts: list[Fact]
    target: Target


class ZoneReference(BaseModel):
    name: str
    zone_id: int
    last_irrigation: Fact | None


class Briefing(BaseModel):
    farm_id: int
    farm_name: str
    generated_at: datetime
    data_as_of: datetime | None
    time_mode: Literal["simulation", "historical"]
    completeness: Literal["complete", "partial", "none"]
    explanation_source: Literal["template", "model"]
    items: list[Warning]
    water: Fact | None
    zones: list[ZoneReference]
    unavailable: list[str]
