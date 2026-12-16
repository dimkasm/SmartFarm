from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api import auth, briefing, controls, farm, health, monitoring, plantings, resources
from app.auth import OperatorAuth, bearer, require_operator
from app.errors import ApiError, missing, register_handlers, respond
from app.settings import AuthSettings, briefing_reading_max_age_minutes, database_url

API = "/api/v1"
PUBLIC_API = {("GET", f"{API}/health"), ("POST", f"{API}/auth/login")}
DIST = Path(__file__).resolve().parents[1] / "frontend/dist"


@asynccontextmanager
async def lifespan(app):
    app.state.auth = OperatorAuth(AuthSettings.from_env())
    database_url()
    briefing_reading_max_age_minutes()
    yield


def create_app():
    app = FastAPI(title="SmartFarm", lifespan=lifespan, redirect_slashes=False)
    register_handlers(app)
    @app.middleware("http")
    async def authorize_before_body(request: Request, call_next):
        path = request.scope["path"]
        if path.startswith(f"{API}/") and (request.method, path) not in PUBLIC_API:
            try:
                require_operator(request, await bearer(request))
            except ApiError as exc:
                return respond(exc)
        return await call_next(request)

    app.include_router(auth.router, prefix=API)
    app.include_router(health.router, prefix=API)

    protected = APIRouter(prefix=API, dependencies=[Depends(require_operator)])
    for module in (monitoring, controls, farm, plantings, resources, briefing):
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

    @app.get("/greenhouses/{greenhouse_id:int}", include_in_schema=False)
    def greenhouse_page(greenhouse_id: int):
        return index()

    @app.get("/farms/{farm_id:int}", include_in_schema=False)
    def farm_page(farm_id: int):
        return index()

    for path in ("/", "/farm", "/farms", "/login", "/resources", "/alerts", "/reports", "/profile", "/appearance"):
        app.add_api_route(path, index, methods=["GET"], include_in_schema=False)
    return app


app = create_app()
