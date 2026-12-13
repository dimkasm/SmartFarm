import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.routing import Match

from app.api import auth, controls, farm, health, monitoring, plantings, resources
from app.auth import OperatorAuth, bearer, require_operator
from app.errors import ApiError, error_responses, missing, register_handlers, respond
from app.settings import AuthSettings, database_url

API = "/api/v1"
LOGIN = ("POST", f"{API}/auth/login")
PUBLIC_API = {("GET", f"{API}/health"), LOGIN}
DIST = Path(__file__).resolve().parents[1] / "frontend/dist"


@asynccontextmanager
async def lifespan(app):
    app.state.auth = OperatorAuth(AuthSettings.from_env())
    database_url()
    yield


async def authorize_operation(request: Request):
    try:
        require_operator(request, await bearer(request))
    except ApiError:
        # Only on rejection: let the router return its normal 404 or 405 if
        # there is no endpoint for this method and path. Never read a body here.
        if any(route.matches(request.scope)[0] is Match.FULL for route in request.app.routes):
            raise


def create_app():
    app = FastAPI(title="SmartFarm", lifespan=lifespan, redirect_slashes=False)
    register_handlers(app)

    @app.middleware("http")
    async def api_boundary(request: Request, call_next):
        path = request.scope["path"]
        if not path.startswith(f"{API}/"):
            return await call_next(request)

        route = (request.method, path)
        try:
            # Authenticate before FastAPI reads the body, even if its JSON is invalid.
            if route not in PUBLIC_API:
                await authorize_operation(request)
            response = await call_next(request)
        except ApiError as exc:
            response = respond(exc)
        except Exception as exc:
            # An exception message or traceback can contain submitted credentials.
            logging.getLogger(__name__).error("API request failed (%s)", type(exc).__name__)
            response = respond(ApiError(500, "INTERNAL_ERROR", "Ошибка сервера."))

        response.headers["Cache-Control"] = "no-store"
        if route == LOGIN:
            logging.getLogger("uvicorn.error").info("operator_login status=%d", response.status_code)
        return response

    app.include_router(auth.router, prefix=API)
    app.include_router(health.router, prefix=API)

    protected = APIRouter(
        prefix=API, dependencies=[Depends(require_operator)], responses=error_responses(401, 422, 500, 503)
    )
    for module in (monitoring, controls, farm, plantings, resources):
        protected.include_router(module.router)
    app.include_router(protected)

    if (DIST / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    def index():
        if not (DIST / "index.html").is_file():
            raise missing()
        return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-cache"})

    @app.get("/zones/{zone_id:int}", include_in_schema=False)
    def zone_page(zone_id: int):
        return index()

    for path in ("/", "/farm", "/login", "/resources", "/alerts", "/reports"):
        app.add_api_route(path, index, methods=["GET"], include_in_schema=False)
    return app


app = create_app()
