"""Read-only reports over source-local timestamps, independent of farm clocks."""
from datetime import datetime, timedelta
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from psycopg import RawCursor
from pydantic import BaseModel, Field, NaiveDatetime

from app.db import connect
from app.errors import error_responses, invalid, missing

router = APIRouter()
REPORT = (Path(__file__).resolve().parents[2] / "sql/reports/climate_archive_report.sql").read_text(encoding="utf-8")
Bucket = Literal["hour", "day"]
LOCAL_TIME = r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$"


class Statistics(BaseModel):
    min: float | None
    avg: float | None
    max: float | None
    observations: int


class Metric(Statistics):
    unit: str
    missing: int
    coverage_pct: float | None


class Point(Statistics):
    bucket_start: NaiveDatetime


class ClimateReport(BaseModel):
    source: str
    site_name: str
    section: str
    source_doi: str
    license: str
    timezone: str | None
    first_reading: NaiveDatetime | None
    last_reading: NaiveDatetime | None
    start: NaiveDatetime = Field(alias="from")
    to: NaiveDatetime
    bucket: Bucket
    rows_count: int
    metrics: dict[str, Metric]
    series: dict[str, list[Point]]


@router.get("/reports/climate-archive", response_model=ClimateReport, responses=error_responses(404))
def climate_archive(
    source: Annotated[str, Query(min_length=1, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")],
    start: Annotated[str, Query(alias="from", pattern=LOCAL_TIME)],
    to: Annotated[str, Query(pattern=LOCAL_TIME)],
    bucket: Bucket,
):
    try:
        begin, end = datetime.fromisoformat(start), datetime.fromisoformat(to)
    except ValueError:
        raise invalid() from None
    if end < begin:
        raise invalid("Конец периода раньше начала.")
    first = begin.replace(minute=0, second=0, microsecond=0)
    if bucket == "day":
        first = first.replace(hour=0)
    step = timedelta(hours=1) if bucket == "hour" else timedelta(days=1)
    if end - first > 1000 * step:
        raise invalid("Выберите не более 1 000 интервалов или измените группировку.")

    with connect(snapshot=True) as db, RawCursor(db) as cursor:
        cursor.execute(REPORT, (source, begin, end, bucket))
        row = cursor.fetchone()
        if row is None:
            raise missing()
        return row["report"]
