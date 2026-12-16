"""REST v1 response models, shared by FastAPI validation and Swagger."""

from datetime import timezone
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import AfterValidator, AwareDatetime, BaseModel, Field, PlainSerializer

from app import schemas

# PostgreSQL and Python work in NUMERIC/Decimal. Only the JSON boundary uses
# numbers instead of Pydantic's default quoted decimal representation.
Number = Annotated[Decimal, Field(allow_inf_nan=False), PlainSerializer(float, return_type=float, when_used="json")]
Timestamp = Annotated[AwareDatetime, AfterValidator(lambda value: value.astimezone(timezone.utc))]


class ErrorDetail(BaseModel):
    code: str
    message: str
    details: dict[str, object]


class ErrorResponse(BaseModel):
    error: ErrorDetail


class Login(BaseModel):
    access_token: str
    token_type: Literal["bearer"]
    expires_in: int


class Health(BaseModel):
    status: Literal["ok"]
    db: Literal[True]


class IrrigationRecord(BaseModel):
    id: int
    started_at: Timestamp
    ended_at: Timestamp | None
    mode: schemas.EquipmentMode


class Zone(BaseModel):
    id: int
    greenhouse_id: int
    name: str
    area_m2: Number
    active_planting_id: int | None


class CatalogZone(Zone):
    has_history: bool


class Greenhouse(BaseModel):
    id: int
    name: str
    area_m2: Number | None
    layout_version: int
    zones: list[CatalogZone]


class Farm(BaseModel):
    id: int
    name: str
    greenhouses: list[Greenhouse]


class Farms(BaseModel):
    items: list[Farm]


class Thresholds(BaseModel):
    moisture_min: Number
    moisture_target: Number
    moisture_max: Number
    temp_min: Number
    temp_target: Number
    temp_max: Number


class Crop(Thresholds):
    id: int
    crop_type: str
    name: str
    growth_days: int
    yield_kg_m2: Number


class Crops(BaseModel):
    items: list[Crop]


class Planting(Thresholds):
    id: int
    zone_id: int
    crop_id: int
    crop_name: str
    quantity: int
    planted_at: Timestamp
    expected_at: Timestamp
    finished_at: Timestamp | None
    status: schemas.PlantingStatus
    expected_kg: Number
    area_m2_snapshot: Number


class Plantings(BaseModel):
    items: list[Planting]


class Harvest(BaseModel):
    id: int
    planting_id: int
    harvested_at: Timestamp
    total_kg: Number
    waste_kg: Number
    good_kg: Number


class Harvests(BaseModel):
    items: list[Harvest]


class Reading(BaseModel):
    sensor_id: int
    kind: schemas.SensorKind
    measured_at: Timestamp
    value: Number


class Readings(BaseModel):
    items: list[Reading]


class SensorOverview(BaseModel):
    id: int
    kind: schemas.SensorKind
    status: Literal["ONLINE", "OFFLINE"]
    value: Number | None
    measured_at: Timestamp | None
    is_stale: bool


class Equipment(BaseModel):
    id: int
    zone_id: int
    kind: Literal["PUMP", "FAN"]
    mode: schemas.EquipmentMode
    is_on: bool
    manual_requested: bool
    power_kw: Number
    flow_l_min: Number


class Scenario(BaseModel):
    zone_id: int
    scenario: schemas.Scenario


class ZoneOverview(Zone):
    greenhouse_name: str
    scenario: schemas.Scenario
    planting: Planting | None
    sensors: list[SensorOverview]
    equipment: list[Equipment]
    active_alert_count: int


class SimState(BaseModel):
    simulated_at: Timestamp
    mode: schemas.Mode
    pending_step: bool
    tick_no: int
    heartbeat_at: Timestamp | None
    worker_alive: bool


class Resources(BaseModel):
    water_l: Number
    water_price_per_l: Number
    energy_price_per_kwh: Number


class Dashboard(BaseModel):
    simulation: SimState
    resources: Resources
    zones: list[ZoneOverview]
    active_alert_count: int


class FarmAlertCounts(BaseModel):
    WARNING: int
    CRITICAL: int


class AllFarmsDashboard(BaseModel):
    simulation: None
    resources: None
    farm_simulations: dict[int, SimState]
    farm_alert_counts: dict[int, FarmAlertCounts]
    zones: list[ZoneOverview]
    active_alert_count: int


class Refill(BaseModel):
    water_l: Number
    movement_id: int
    quantity_l: Number


class Movement(BaseModel):
    id: int
    kind: schemas.ResourceKind
    direction: Literal["REFILL", "USE"]
    quantity: Number
    unit_price: Number
    occurred_at: Timestamp
    run_id: int | None
    zone_id: int | None
    operation_key: str


class Movements(BaseModel):
    items: list[Movement]
    total: int


class Alert(BaseModel):
    id: int
    farm_id: int
    zone_id: int | None
    code: Literal["WATER_EMPTY", "SENSOR_OFFLINE_MOISTURE", "SENSOR_OFFLINE_TEMP", "LOW_MOISTURE", "HIGH_TEMP"]
    severity: Literal["WARNING", "CRITICAL"]
    status: Literal["OPEN", "ACKNOWLEDGED", "RESOLVED"]
    opened_at: Timestamp
    acknowledged_at: Timestamp | None
    resolved_at: Timestamp | None


class Alerts(BaseModel):
    items: list[Alert]
    total: int


class ZoneReportTotals(BaseModel):
    water_l: Number
    energy_kwh: Number
    resource_cost: Number
    good_kg: Number
    waste_kg: Number
    pump_runtime_min: Number
    fan_runtime_min: Number
    readings_count: int
    out_of_range_count: int
    out_of_range_pct: Number | None


class ZoneReport(ZoneReportTotals):
    zone_id: int
    zone_name: str


class ZoneReportPage(BaseModel):
    start: Timestamp = Field(alias="from")
    to: Timestamp
    items: list[ZoneReport]
    totals: ZoneReportTotals


class PlantingReport(BaseModel):
    planting_id: int
    zone_id: int
    crop_name: str
    status: schemas.PlantingStatus
    expected_kg: Number
    good_kg: Number
    waste_kg: Number
    yield_kg_m2: Number
    completion_pct: Number
    planted_at: Timestamp
    finished_at: Timestamp | None


class PlantingReports(BaseModel):
    items: list[PlantingReport]
