from typing import Annotated

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, StringConstraints

from app.auth import TOKEN_TTL

router = APIRouter()


class Login(BaseModel):
    username: Annotated[str, StringConstraints(strict=True, min_length=1, max_length=100)]
    password: Annotated[str, StringConstraints(strict=True, min_length=1, max_length=128)]


@router.post("/auth/login")
def login(body: Login, request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    token = request.app.state.auth.login(body.username, body.password)
    return {"access_token": token, "token_type": "bearer", "expires_in": TOKEN_TTL}
