from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from fastapi import Depends, Path, Query
from pydantic import (
    AwareDatetime, BaseModel, BeforeValidator, ConfigDict, Field,
    NonNegativeFloat, PositiveFloat, StringConstraints, model_validator,
)
from pydantic.json_schema import SkipJsonSchema

from app.errors import invalid

Mode = Literal["PAUSED", "RUNNING"]
EquipmentMode = Literal["AUTO", "MANUAL"]
Scenario = Literal["NORMAL", "DRY", "HOT", "SENSOR_OFFLINE"]
SensorKind = Literal["TEMP", "MOISTURE"]
ResourceKind = Literal["WATER_L", "ENERGY_KWH"]
PlantingStatus = Literal["ACTIVE", "FINISHED"]
Id = Annotated[int, Field(gt=0, le=2**63 - 1, strict=True)]
RouteId = Annotated[int, Path(gt=0, le=2**63 - 1)]
ZoneFilter = Annotated[int | None, Query(gt=0, le=2**63 - 1)]
FarmId = Annotated[int, Query(gt=0, le=2**63 - 1)]
FarmView = FarmId | Literal["all"] | None
Quantity = Annotated[int, Field(gt=0, le=2**31 - 1, strict=True)]
Name = Annotated[str, StringConstraints(
    strict=True, strip_whitespace=True, min_length=1, max_length=100, pattern=r"^[^\x00]+$",
)]


def json_number(value):
    # Decimal also accepts numeric strings; the REST contract requires JSON numbers.
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        raise ValueError("Expected a JSON number")
    return value


Amount = Annotated[Decimal, Field(max_digits=14, decimal_places=4, allow_inf_nan=False)]
Number = Annotated[Amount, BeforeValidator(json_number, json_schema_input_type=float)]
Positive = Annotated[Amount, Field(gt=0), BeforeValidator(json_number, json_schema_input_type=PositiveFloat)]
Nonnegative = Annotated[Amount, Field(ge=0), BeforeValidator(json_number, json_schema_input_type=NonNegativeFloat)]
Limit = Annotated[int, Query(ge=1, le=1000)]
Offset = Annotated[int, Query(ge=0, le=2**31 - 1)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


# None is an internal default for omitted fields, not an accepted PATCH value.
Omitted = SkipJsonSchema[None]


class Patch(Input):
    model_config = ConfigDict(json_schema_extra={"minProperties": 1})

    @model_validator(mode="after")
    def present_fields_cannot_be_null(self):
        if not self.model_fields_set or any(getattr(self, key) is None for key in self.model_fields_set):
            raise ValueError("Provide at least one non-null field")
        return self


class FarmData(Input):
    name: Name


class LayoutZone(Input):
    id: Id | None = None
    name: Name
    area_m2: Positive


class GreenhouseData(Input):
    name: Name
    area_m2: Positive
    zones: Annotated[list[LayoutZone], Field(max_length=100)]


class GreenhouseUpdate(GreenhouseData):
    layout_version: Annotated[int, Field(ge=0, le=2**31 - 1, strict=True)]


class ZoneCreate(Input):
    greenhouse_id: Id
    name: Name
    area_m2: Positive


class ZoneUpdate(Patch):
    name: Name | Omitted = None
    area_m2: Positive | Omitted = None


class CropData(Input):
    name: Name
    crop_type: Name = "Прочие"
    growth_days: Quantity
    yield_kg_m2: Positive
    moisture_min: Number
    moisture_target: Number
    moisture_max: Number
    temp_min: Number
    temp_target: Number
    temp_max: Number


class CropUpdate(Patch):
    name: Name | Omitted = None
    crop_type: Name | Omitted = None
    growth_days: Quantity | Omitted = None
    yield_kg_m2: Positive | Omitted = None
    moisture_min: Number | Omitted = None
    moisture_target: Number | Omitted = None
    moisture_max: Number | Omitted = None
    temp_min: Number | Omitted = None
    temp_target: Number | Omitted = None
    temp_max: Number | Omitted = None


class PlantingCreate(Input):
    zone_id: Id
    crop_id: Id
    quantity: Quantity


class PlantingUpdate(Input):
    quantity: Quantity


class HarvestCreate(Input):
    total_kg: Positive
    waste_kg: Nonnegative

    @model_validator(mode="after")
    def validate_waste(self):
        if self.waste_kg > self.total_kg:
            raise ValueError("Waste exceeds total")
        return self


class SimulationModeChange(Input):
    mode: Mode


class ScenarioChange(Input):
    scenario: Scenario


class EquipmentModeChange(Input):
    mode: EquipmentMode


class EquipmentCommand(Input):
    command: Literal["ON", "OFF"]


class RefillRequest(Input):
    quantity_l: Positive
    operation_key: UUID


def iso_timestamp(value):
    # AwareDatetime alone also accepts Unix timestamps. The API expects ISO 8601.
    if not isinstance(value, str) or "T" not in value.upper():
        raise ValueError("Expected an ISO date and time")
    return value


Timestamp = Annotated[AwareDatetime, BeforeValidator(iso_timestamp)]


def date_range(
    start: Annotated[Timestamp, Query(alias="from")],
    end: Annotated[Timestamp, Query(alias="to")],
):
    try:
        start, end = start.astimezone(UTC), end.astimezone(UTC)
    except OverflowError:
        raise invalid("Дата вне допустимого диапазона UTC.") from None
    if start >= end:
        raise invalid("Начало периода должно быть раньше окончания.")
    return start, end


Period = Annotated[tuple[datetime, datetime], Depends(date_range)]
