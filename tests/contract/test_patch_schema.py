"""Partial updates may omit individual properties, but cannot clear them."""

import pytest
from pydantic import ValidationError

from app.main import create_app
from app.schemas import CropUpdate, ZoneUpdate


def test_partial_update_docs_match_input_validation():
    schemas = create_app().openapi()["components"]["schemas"]
    for model in (ZoneUpdate, CropUpdate):
        schema = schemas[model.__name__]
        assert schema["minProperties"] == 1 and not schema.get("required")
        assert schema["additionalProperties"] is False
        assert model(name="Базилик").model_dump(exclude_unset=True) == {"name": "Базилик"}
        with pytest.raises(ValidationError):
            model.model_validate({})
        for field, info in schema["properties"].items():
            assert info["type"] in {"string", "integer", "number"}
            assert "default" not in info
            with pytest.raises(ValidationError):
                model.model_validate({field: None})
