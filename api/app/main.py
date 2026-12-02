"""Chicago Crime Explorer API."""
from __future__ import annotations

import json
import os
from contextlib import asynccontextmanager
from datetime import date

from fastapi import Depends, FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool
from pydantic import BaseModel

from .filters import AREA_PRED, TYPE_PRED, Filters, filters

pool = ConnectionPool(
    os.environ.get("DATABASE_URL", "postgresql://crime:crime@localhost:5434/crime"),
    min_size=1, max_size=int(os.environ.get("DB_POOL_SIZE", "5")), open=False,
    kwargs={"row_factory": dict_row},
)


@asynccontextmanager
async def lifespan(_: FastAPI):
    pool.open(wait=True, timeout=30)
    yield
    pool.close()


app = FastAPI(
    title="Chicago Crime Explorer API",
    description="Aggregated, population-normalised views of Chicago Police Department incident data.",
    version="1.0.0",
    lifespan=lifespan,
)
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET"])


def query(sql: str, params: dict | None = None) -> list[dict]:
    with pool.connection() as conn:
        return conn.execute(sql, params or {}).fetchall()


def cache(response: Response, seconds: int = 300) -> None:
    response.headers["Cache-Control"] = f"public, max-age={seconds}"


# ------------------------------------------------------------------ models
class AreaStat(BaseModel):
    id: int
    name: str
    population: int | None
    incidents: int
    arrests: int
    rate_per_1k: float | None          # incidents per 1,000 residents per year
    arrest_rate: float | None


class TrendPoint(BaseModel):
    month: date
    incidents: int
    partial: bool                      # current month: data still arriving


class TrendSeries(BaseModel):
    key: str
    name: str
    points: list[TrendPoint]


class TypeCount(BaseModel):
    type: str
    incidents: int
    arrests: int


class HeatCell(BaseModel):
    dow: int                           # 0 = Sunday
    hour: int
    incidents: int


class Heatmap(BaseModel):
    cells: list[HeatCell]
    total: int
    midnight_share: float              # share recorded at exactly 00:00 (often "time unknown")


# ------------------------------------------------------------------ endpoints
@app.get("/api/health")
def health():
    """Liveness only: doesn't touch the DB, so platform health checks don't keep a
    serverless Postgres awake (and burning free-tier compute hours) around the clock."""
    return {"status": "ok"}


@app.get("/api/ready")
def ready():
    query("SELECT 1")
    return {"status": "ok", "database": "ok"}


@app.get("/api/meta")
def meta(response: Response):
    cache(response, 600)
    span = query(
        "SELECT min(month) AS min_month, max(month) AS max_month, sum(incidents)::bigint AS total FROM crime_monthly"
    )[0]
    types = query(
        "SELECT primary_type AS name, sum(incidents)::int AS incidents FROM crime_monthly "
        "GROUP BY 1 ORDER BY 2 DESC"
    )
    areas = query("SELECT id, name, population FROM community_areas ORDER BY name")
    etl = query(
        "SELECT finished_at, mode, rows_upserted FROM etl_runs WHERE status = 'ok' "
        "ORDER BY finished_at DESC LIMIT 1"
    )
    latest = query("SELECT max(occurred_at) AS latest_incident FROM crimes")[0]
    return {**span, **latest, "types": types, "areas": areas, "last_etl": etl[0] if etl else None}


@app.get("/api/areas/geojson")
def areas_geojson(response: Response):
    cache(response, 86400)
    rows = query(
        """
        SELECT id, name, population,
               ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, 0.0002), 5) AS geometry
        FROM community_areas ORDER BY id
        """
    )
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "id": r["id"],
                "properties": {"id": r["id"], "name": r["name"], "population": r["population"]},
                "geometry": json.loads(r["geometry"]),
            }
            for r in rows
        ],
    }


@app.get("/api/areas/stats", response_model=list[AreaStat])
def area_stats(response: Response, f: Filters = Depends(filters)):
    cache(response)
    return query(
        f"""
        WITH agg AS (
            SELECT community_area, sum(incidents) AS incidents, sum(arrests) AS arrests
            FROM crime_monthly
            WHERE month >= %(start)s AND month < %(end)s AND {TYPE_PRED}
            GROUP BY 1
        ), span AS (   -- months that actually have data inside the window
            SELECT greatest(count(DISTINCT month), 1) AS months
            FROM crime_monthly WHERE month >= %(start)s AND month < %(end)s
        )
        SELECT a.id, a.name, a.population,
               coalesce(g.incidents, 0)::int AS incidents,
               coalesce(g.arrests, 0)::int AS arrests,
               round((coalesce(g.incidents, 0) * 1000.0 / nullif(a.population, 0)
                      * 12.0 / span.months)::numeric, 2)::float AS rate_per_1k,
               round((g.arrests::numeric / nullif(g.incidents, 0)), 4)::float AS arrest_rate
        FROM community_areas a CROSS JOIN span
        LEFT JOIN agg g ON g.community_area = a.id
        ORDER BY a.id
        """,
        f.params,
    )


@app.get("/api/trends", response_model=list[TrendSeries])
def trends(response: Response, f: Filters = Depends(filters)):
    """Monthly counts: one citywide series, or one series per requested area."""
    cache(response)
    rows = query(
        f"""
        WITH months AS (
            SELECT generate_series(%(start)s::date, %(end)s::date - interval '1 month', interval '1 month')::date AS month
        ), keys AS (
            SELECT unnest(coalesce(%(areas)s::int[], ARRAY[0])) AS key
        ), counts AS (
            SELECT CASE WHEN %(areas)s::int[] IS NULL THEN 0 ELSE community_area END AS key,
                   month, sum(incidents)::int AS incidents
            FROM crime_monthly
            WHERE month >= %(start)s AND month < %(end)s AND {TYPE_PRED} AND {AREA_PRED}
            GROUP BY 1, 2
        )
        SELECT k.key, m.month, coalesce(c.incidents, 0) AS incidents,
               m.month = (SELECT max(month) FROM crime_monthly) AS partial,
               m.month > (SELECT max(month) FROM crime_monthly) AS future
        FROM keys k CROSS JOIN months m
        LEFT JOIN counts c ON c.key = k.key AND c.month = m.month
        ORDER BY k.key, m.month
        """,
        f.params,
    )
    names = {r["id"]: r["name"] for r in query("SELECT id, name FROM community_areas")}
    series: dict[int, TrendSeries] = {}
    for r in rows:
        if r["future"]:
            continue
        s = series.setdefault(
            r["key"],
            TrendSeries(key=str(r["key"]) if r["key"] else "citywide",
                        name=names.get(r["key"], "Chicago (citywide)"), points=[]),
        )
        s.points.append(TrendPoint(month=r["month"], incidents=r["incidents"], partial=r["partial"]))
    return list(series.values())


@app.get("/api/types", response_model=list[TypeCount])
def types(response: Response, f: Filters = Depends(filters), limit: int = Query(12, ge=1, le=50)):
    cache(response)
    return query(
        f"""
        SELECT primary_type AS type, sum(incidents)::int AS incidents, sum(arrests)::int AS arrests
        FROM crime_monthly
        WHERE month >= %(start)s AND month < %(end)s AND {TYPE_PRED} AND {AREA_PRED}
        GROUP BY 1 ORDER BY 2 DESC LIMIT %(limit)s
        """,
        {**f.params, "limit": limit},
    )


@app.get("/api/heatmap", response_model=Heatmap)
def heatmap(response: Response, f: Filters = Depends(filters)):
    """Day-of-week x hour-of-day counts, read from raw incidents (time of day isn't pre-aggregated)."""
    cache(response)
    rows = query(
        f"""
        SELECT extract(dow FROM occurred_at)::int AS dow, extract(hour FROM occurred_at)::int AS hour,
               count(*)::int AS incidents,
               count(*) FILTER (WHERE occurred_at::time = '00:00')::int AS at_midnight
        FROM crimes
        WHERE occurred_at >= %(start)s AND occurred_at < %(end)s AND {TYPE_PRED} AND {AREA_PRED}
        GROUP BY 1, 2
        """,
        f.params,
    )
    total = sum(r["incidents"] for r in rows)
    midnight = sum(r["at_midnight"] for r in rows)
    return Heatmap(
        cells=[HeatCell(dow=r["dow"], hour=r["hour"], incidents=r["incidents"]) for r in rows],
        total=total,
        midnight_share=round(midnight / total, 4) if total else 0.0,
    )


@app.get("/api/areas/{area_id}")
def area_detail(area_id: int, response: Response, f: Filters = Depends(filters)):
    cache(response)
    area = query(
        """
        SELECT id, name, population, acs_year, hh_under_25k, hh_25k_50k, hh_50k_75k,
               hh_75k_125k, hh_over_125k
        FROM community_areas WHERE id = %(id)s
        """,
        {"id": area_id},
    )
    if not area:
        raise HTTPException(404, "unknown community area")
    stats = area_stats(response, f)
    ranked = sorted((s for s in stats if s["rate_per_1k"] is not None), key=lambda s: -s["rate_per_1k"])
    me = next(s for s in stats if s["id"] == area_id)
    city_inc = sum(s["incidents"] for s in stats)
    city_pop = sum(s["population"] or 0 for s in stats)
    scoped = Filters(f.start, f.end, f.types, [area_id])
    a = area[0]
    households = sum(a[k] or 0 for k in ("hh_under_25k", "hh_25k_50k", "hh_50k_75k", "hh_75k_125k", "hh_over_125k"))
    return {
        **a,
        "households": households,
        "share_hh_under_25k": round(a["hh_under_25k"] / households, 4) if households else None,
        **{k: me[k] for k in ("incidents", "arrests", "rate_per_1k", "arrest_rate")},
        "rate_rank": next((i + 1 for i, s in enumerate(ranked) if s["id"] == area_id), None),
        "areas_ranked": len(ranked),
        "city_rate_per_1k": round(city_inc * 1000 / city_pop * 12 / max(f.months, 1), 2) if city_pop else None,
        "top_types": types(response, scoped, limit=6),
    }


@app.get("/api/incidents")
def incidents(
    response: Response,
    f: Filters = Depends(filters),
    bbox: str = Query(..., description="minLon,minLat,maxLon,maxLat"),
    limit: int = Query(1500, ge=1, le=5000),
):
    """Individual incidents inside the visible map area (uses the GiST spatial index)."""
    cache(response, 120)
    try:
        min_lon, min_lat, max_lon, max_lat = map(float, bbox.split(","))
    except ValueError:
        raise HTTPException(422, "bbox must be minLon,minLat,maxLon,maxLat")
    if (max_lon - min_lon) * (max_lat - min_lat) > 0.05:
        raise HTTPException(422, "area too large; zoom in to see individual incidents")
    rows = query(
        f"""
        SELECT id, occurred_at, primary_type, description, location_description, arrest,
               ST_X(geom) AS lon, ST_Y(geom) AS lat
        FROM crimes
        WHERE geom && ST_MakeEnvelope(%(x0)s, %(y0)s, %(x1)s, %(y1)s, 4326)
          AND occurred_at >= %(start)s AND occurred_at < %(end)s AND {TYPE_PRED} AND {AREA_PRED}
        ORDER BY occurred_at DESC
        LIMIT %(limit)s
        """,
        {**f.params, "x0": min_lon, "y0": min_lat, "x1": max_lon, "y1": max_lat, "limit": limit + 1},
    )
    truncated = len(rows) > limit
    return {"truncated": truncated, "incidents": rows[:limit]}
