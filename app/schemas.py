from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from fastapi import Depends, Path, Query
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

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
Name = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=100)]
Number = Annotated[Decimal, Field(max_digits=14, decimal_places=4, allow_inf_nan=False)]
Positive = Annotated[Number, Field(gt=0)]
Nonnegative = Annotated[Number, Field(ge=0)]
Limit = Annotated[int, Query(ge=1, le=1000)]
Offset = Annotated[int, Query(ge=0, le=2**31 - 1)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Patch(Input):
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
    name: Name | None = None
    area_m2: Positive | None = None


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
    name: Name | None = None
    crop_type: Name | None = None
    growth_days: Quantity | None = None
    yield_kg_m2: Positive | None = None
    moisture_min: Number | None = None
    moisture_target: Number | None = None
    moisture_max: Number | None = None
    temp_min: Number | None = None
    temp_target: Number | None = None
    temp_max: Number | None = None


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


class Refill(Input):
    quantity_l: Positive
    operation_key: UUID


def date_range(
    start: Annotated[AwareDatetime, Query(alias="from")],
    end: Annotated[AwareDatetime, Query(alias="to")],
):
    if start >= end:
        raise invalid("Начало периода должно быть раньше окончания.")
    return start, end


Period = Annotated[tuple[datetime, datetime], Depends(date_range)]
