"""Cross-cutting REST v1 invariants for the generated Swagger contract."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from pydantic import ValidationError

from app import responses as dto
from app.main import create_app


def test_openapi_describes_success_and_error_bodies():
    schema = create_app().openapi()
    components = schema["components"]["schemas"]
    operations = {
        (verb, path): operation
        for path, methods in schema["paths"].items()
        for verb, operation in methods.items()
    }
    assert len(operations) == 50
    for (verb, path), operation in operations.items():
        answers = operation["responses"]
        success, = [status for status in answers if status.startswith("2")]
        if verb == "delete":
            assert success == "204" and "content" not in answers[success]
        else:
            body = answers[success]["content"]["application/json"]["schema"]
            variants = body.get("anyOf", [body])
            if path == "/api/v1/dashboard":
                assert {item["$ref"].split("/")[-1] for item in variants} == {"Dashboard", "AllFarmsDashboard"}
            for variant in variants:
                model = components[variant["$ref"].split("/")[-1]]
                assert model["type"] == "object" and model["required"], (verb, path)
                assert set(model["required"]) == set(model["properties"]), (verb, path)

        # No default FastAPI HTTPValidationError where clients read error.code.
        for status, response in answers.items():
            if status.startswith(("4", "5")):
                error = response["content"]["application/json"]["schema"]
                assert error["$ref"] == "#/components/schemas/ErrorResponse", (verb, path, status)
    assert set(components["ErrorDetail"]["required"]) == {"code", "message", "details"}


def test_json_numbers_nullable_values_and_utc_have_matching_documentation():
    models = create_app().openapi()["components"]["schemas"]
    totals = models["ZoneReportTotals"]["properties"]
    assert totals["resource_cost"]["type"] == "number"
    assert {option["type"] for option in totals["out_of_range_pct"]["anyOf"]} == {"number", "null"}
    report = models["ZoneReportPage"]
    assert set(report["required"]) == {"from", "to", "items", "totals"}
    assert report["properties"]["from"]["format"] == "date-time"
    assert models["Movement"]["properties"]["operation_key"]["type"] == "string"

    at = datetime(2026, 1, 1, 11, tzinfo=timezone(timedelta(hours=3)))
    row = dto.Movement(id=1, kind="WATER_L", direction="REFILL", quantity=Decimal("10.1254"),
                       unit_price=Decimal("0.1000"), occurred_at=at, run_id=None, zone_id=None,
                       operation_key="seed-water")
    assert row.quantity == Decimal("10.1254")
    payload = row.model_dump(mode="json")
    assert payload["quantity"] == 10.1254 and payload["unit_price"] == 0.1
    assert payload["occurred_at"] == "2026-01-01T08:00:00Z"
    assert payload["run_id"] is None and payload["zone_id"] is None


def test_output_rejects_bad_readings_and_excludes_internal_columns():
    data = {"sensor_id": 5, "kind": "TEMP", "measured_at": "2026-01-01T08:00:00Z", "value": 20}
    assert dto.Reading(**data, private_column="internal").model_dump(mode="json") == data
    for change in ({"value": Decimal("NaN")}, {"measured_at": "2026-01-01T08:00:00"}, {"kind": "UNKNOWN"}):
        with pytest.raises(ValidationError):
            dto.Reading(**{**data, **change})
