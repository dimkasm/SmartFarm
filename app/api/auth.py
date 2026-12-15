from typing import Annotated

from fastapi import APIRouter, Request
from pydantic import Field, SecretStr, StringConstraints

from app import responses as dto
from app.auth import TOKEN_TTL
from app.errors import error_responses
from app.schemas import Input

router = APIRouter()


class LoginRequest(Input):
    username: Annotated[str, StringConstraints(strict=True, min_length=1, max_length=100)]
    password: Annotated[SecretStr, Field(strict=True, min_length=1, max_length=128)]


@router.post("/auth/login", response_model=dto.Login, responses=error_responses(401, 422, 429, 500))
def login(body: LoginRequest, request: Request):
    token = request.app.state.auth.login(body.username, body.password.get_secret_value())
    return {"access_token": token, "token_type": "bearer", "expires_in": TOKEN_TTL}
