import logging

import psycopg
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException


class ApiError(Exception):
    def __init__(self, status, code, message, headers=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.headers = headers


def conflict(code, message):
    return ApiError(409, code, message)


def db_unavailable():
    return ApiError(503, "DB_UNAVAILABLE", "База данных недоступна.")


def error_responses(*statuses):
    """Describe the same error envelope in Swagger as in respond()."""
    from app.responses import ErrorResponse

    return {status: {"model": ErrorResponse} for status in statuses}


def missing():
    return ApiError(404, "NOT_FOUND", "Запись не найдена.")


def invalid(message="Проверьте параметры запроса."):
    return ApiError(422, "VALIDATION_ERROR", message)


def respond(error):
    return JSONResponse(
        {"error": {"code": error.code, "message": str(error), "details": {}}},
        status_code=error.status, headers=error.headers,
    )


async def api_error_handler(_request, exc):
    return respond(exc)


async def validation_handler(_request, _exc):
    return respond(invalid())


async def http_error_handler(_request, exc):
    if exc.status_code == 404:
        return respond(missing())
    return respond(ApiError(exc.status_code, "HTTP_ERROR", "Запрос отклонён.", exc.headers))


async def database_error_handler(_request, exc):
    if isinstance(exc, (psycopg.OperationalError, psycopg.errors.UndefinedTable)):
        return respond(db_unavailable())
    if exc.sqlstate == "23503":
        return respond(conflict("HISTORY_EXISTS", "Запись используется в истории фермы."))
    # Two farms can concurrently reserve the same global refill UUID. The
    # second write may reach the unique index before the routine sees a retry.
    if exc.sqlstate == "SF001" or (
        exc.sqlstate == "23505" and exc.diag.constraint_name == "resource_movements_operation_key_key"
    ):
        return respond(conflict("IDEMPOTENCY_CONFLICT", "Этот ключ уже использован для другой операции."))
    if exc.sqlstate == "23505":
        return respond(conflict("DUPLICATE_NAME", "Такая запись уже существует."))
    if exc.sqlstate in {"22003", "23514"}:
        return respond(invalid())
    logging.getLogger(__name__).error("Database request failed (%s)", exc.sqlstate)
    return respond(ApiError(500, "INTERNAL_ERROR", "Ошибка сервера."))


def register_handlers(app):
    app.add_exception_handler(ApiError, api_error_handler)
    app.add_exception_handler(RequestValidationError, validation_handler)
    app.add_exception_handler(HTTPException, http_error_handler)
    app.add_exception_handler(psycopg.Error, database_error_handler)
