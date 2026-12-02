"""Unit tests for filter parsing + integration tests against a loaded database.

Run inside the API container:  docker compose exec api pytest -q
"""
from datetime import date

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.filters import filters, months_between, next_month, parse_month
from app.main import app


# ---------------------------------------------------------------- unit
def test_parse_month():
    assert parse_month("2024-03") == date(2024, 3, 1)
    for bad in ("2024-13", "2024-3", "24-03", "2024/03", "'; DROP TABLE crimes;--"):
        with pytest.raises(HTTPException):
            parse_month(bad)


def test_month_math():
    assert next_month(date(2024, 12, 1)) == date(2025, 1, 1)
    assert months_between(date(2024, 1, 1), date(2025, 1, 1)) == 12


def test_filters_end_is_inclusive_month():
    f = filters(start="2024-01", end="2024-01", type=["theft"], area=[8])
    assert (f.start, f.end, f.types, f.areas) == (date(2024, 1, 1), date(2024, 2, 1), ["THEFT"], [8])
    with pytest.raises(HTTPException):
        filters(start="2024-05", end="2024-01", type=None, area=None)
    with pytest.raises(HTTPException):
        filters(start="2024-01", end="2024-02", type=None, area=[99])


# ---------------------------------------------------------------- integration
@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def test_area_stats_cover_all_areas(client):
    r = client.get("/api/areas/stats", params={"start": "2024-01", "end": "2024-12"})
    assert r.status_code == 200
    stats = r.json()
    assert len(stats) == 77
    assert sum(s["incidents"] for s in stats) > 100_000


def test_trend_totals_match_area_totals(client):
    p = {"start": "2024-01", "end": "2024-06", "type": "THEFT"}
    trend = client.get("/api/trends", params=p).json()[0]["points"]
    areas = client.get("/api/areas/stats", params=p).json()
    assert len(trend) == 6
    # citywide trend also counts incidents with no community area, so it is >= the area sum
    assert sum(pt["incidents"] for pt in trend) >= sum(a["incidents"] for a in areas)


def test_heatmap_shape(client):
    h = client.get("/api/heatmap", params={"start": "2024-01", "end": "2024-01"}).json()
    assert all(0 <= c["dow"] <= 6 and 0 <= c["hour"] <= 23 for c in h["cells"])
    assert h["total"] == sum(c["incidents"] for c in h["cells"])


def test_incidents_bbox_guard(client):
    r = client.get("/api/incidents", params={"bbox": "-88,41,-87,42"})
    assert r.status_code == 422  # whole-city bbox is refused; the client must zoom in
