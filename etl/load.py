"""ETL: pull Chicago open data into PostGIS.

Sources (City of Chicago Data Portal, Socrata API):
  * ijzp-q8t2  Crimes - 2001 to Present           (incidents)
  * igwz-8jzy  Boundaries - Community Areas        (77 polygons)
  * 7umk-8dtw  ACS 5 Year Data by Community Area    (population + household income)

Usage:
  python load.py                  # first run: full load since START_DATE; later runs: incremental
  python load.py --full           # force a full reload window
  python load.py --since 2023-01-01
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import logging
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date

import psycopg
import requests

log = logging.getLogger("etl")

PORTAL = "https://data.cityofchicago.org/resource"
CRIMES = f"{PORTAL}/ijzp-q8t2.csv"
AREAS = f"{PORTAL}/igwz-8jzy.geojson"
ACS = f"{PORTAL}/7umk-8dtw.json"
PAGE_SIZE = 50_000
CRIME_COLUMNS = [
    "id", "case_number", "date", "primary_type", "description", "location_description",
    "arrest", "domestic", "community_area", "latitude", "longitude", "updated_on",
]

session = requests.Session()
if token := os.getenv("SOCRATA_APP_TOKEN"):  # optional; raises the portal's rate limit
    session.headers["X-App-Token"] = token


def fetch(url: str, params: dict | None = None, attempts: int = 5) -> requests.Response:
    for attempt in range(1, attempts + 1):
        try:
            r = session.get(url, params=params, timeout=180)
            r.raise_for_status()
            return r
        except requests.RequestException as e:
            if attempt == attempts:
                raise
            wait = 2 ** attempt
            log.warning("request failed (%s); retrying in %ss", e, wait)
            time.sleep(wait)
    raise AssertionError("unreachable")


def norm(name: str) -> str:
    return re.sub(r"[^A-Z]", "", name.upper())


def connect(url: str, attempts: int = 30) -> psycopg.Connection:
    for _ in range(attempts):
        try:
            return psycopg.connect(url)
        except psycopg.OperationalError:
            log.info("waiting for database...")
            time.sleep(2)
    raise SystemExit("database never became available")


# ---------------------------------------------------------------- community areas
def load_areas(conn: psycopg.Connection) -> None:
    log.info("loading community area boundaries + ACS demographics")
    boundaries = fetch(AREAS).json()["features"]
    acs = {norm(r["community_area"]): r for r in fetch(ACS, {"$limit": 200}).json()}

    def num(row: dict, key: str) -> int | None:
        v = row.get(key)
        return int(float(v)) if v not in (None, "") else None

    with conn.cursor() as cur:
        for f in boundaries:
            props = f["properties"]
            name = props["community"]
            demo = acs.get(norm(name), {})
            if not demo:
                log.warning("no ACS match for %s", name)
            cur.execute(
                """
                INSERT INTO community_areas
                    (id, name, population, acs_year, hh_under_25k, hh_25k_50k, hh_50k_75k,
                     hh_75k_125k, hh_over_125k, geom)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s,
                        ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326)))
                ON CONFLICT (id) DO UPDATE SET
                    name = EXCLUDED.name, population = EXCLUDED.population,
                    acs_year = EXCLUDED.acs_year, hh_under_25k = EXCLUDED.hh_under_25k,
                    hh_25k_50k = EXCLUDED.hh_25k_50k, hh_50k_75k = EXCLUDED.hh_50k_75k,
                    hh_75k_125k = EXCLUDED.hh_75k_125k, hh_over_125k = EXCLUDED.hh_over_125k,
                    geom = EXCLUDED.geom
                """,
                (
                    int(props["area_numbe"]), name.title().replace("'H", "'h"),
                    num(demo, "total_population"), num(demo, "acs_year"),
                    num(demo, "under_25_000"), num(demo, "_25_000_to_49_999"),
                    num(demo, "_50_000_to_74_999"), num(demo, "_75_000_to_125_000"),
                    num(demo, "_125_000"), json.dumps(f["geometry"]),
                ),
            )
    conn.commit()
    log.info("loaded %d community areas", len(boundaries))


# ---------------------------------------------------------------- crimes
def month_windows(since: date, until: date) -> list[str]:
    """One $where clause per calendar month. A month (~20k rows) fits in a single page, so we
    avoid deep $offset pagination, which the portal serves very slowly on large result sets."""
    windows, cur = [], date(since.year, since.month, 1)
    while cur <= until:
        nxt = date(cur.year + (cur.month == 12), cur.month % 12 + 1, 1)
        lo = max(cur, since)
        windows.append(f"date >= '{lo:%Y-%m-%d}T00:00:00' AND date < '{nxt:%Y-%m-%d}T00:00:00'")
        cur = nxt
    return windows


def crime_pages_parallel(windows: list[str], workers: int = 4):
    """Fetch month windows concurrently; yield pages as they arrive (upserts stay on one connection)."""
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(lambda w: list(crime_pages(w)), w): w for w in windows}
        for fut in as_completed(futures):
            log.info("fetched %s", futures[fut][9:16])
            yield from fut.result()


def crime_pages(where: str):
    offset = 0
    while True:
        params = {
            "$select": ",".join(CRIME_COLUMNS),
            "$where": where,
            "$order": "id",
            "$limit": PAGE_SIZE,
            "$offset": offset,
        }
        rows = list(csv.DictReader(io.StringIO(fetch(CRIMES, params).text)))
        if not rows:
            return
        yield rows
        offset += len(rows)
        if len(rows) < PAGE_SIZE:
            return


def to_record(r: dict) -> tuple | None:
    try:
        lat, lon = r["latitude"], r["longitude"]
        area = int(r["community_area"]) if r["community_area"] else None
        return (
            int(r["id"]), r["case_number"] or None, r["date"], r["primary_type"],
            r["description"] or None, r["location_description"] or None,
            r["arrest"] == "true", r["domestic"] == "true",
            area if area and 1 <= area <= 77 else None,
            float(lon) if lon else None, float(lat) if lat else None,
            r["updated_on"] or None,
        )
    except (KeyError, ValueError):
        return None  # malformed row; skip rather than abort the whole load


def upsert_page(conn: psycopg.Connection, rows: list[dict]) -> int:
    records = [rec for r in rows if (rec := to_record(r))]
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TEMP TABLE IF NOT EXISTS crimes_stage (
                id BIGINT, case_number TEXT, occurred_at TIMESTAMP, primary_type TEXT,
                description TEXT, location_description TEXT, arrest BOOLEAN, domestic BOOLEAN,
                community_area SMALLINT, lon DOUBLE PRECISION, lat DOUBLE PRECISION,
                updated_on TIMESTAMP
            ) ON COMMIT DELETE ROWS
            """
        )
        with cur.copy("COPY crimes_stage FROM STDIN") as copy:
            for rec in records:
                copy.write_row(rec)
        cur.execute(
            """
            INSERT INTO crimes (id, case_number, occurred_at, primary_type, description,
                                location_description, arrest, domestic, community_area,
                                geom, updated_on)
            SELECT DISTINCT ON (id) id, case_number, occurred_at, primary_type, description,
                   location_description, arrest, domestic, community_area,
                   CASE WHEN lon IS NOT NULL AND lat IS NOT NULL
                        THEN ST_SetSRID(ST_MakePoint(lon, lat), 4326) END,
                   updated_on
            FROM crimes_stage
            ORDER BY id, updated_on DESC NULLS LAST
            ON CONFLICT (id) DO UPDATE SET
                case_number = EXCLUDED.case_number, occurred_at = EXCLUDED.occurred_at,
                primary_type = EXCLUDED.primary_type, description = EXCLUDED.description,
                location_description = EXCLUDED.location_description,
                arrest = EXCLUDED.arrest, domestic = EXCLUDED.domestic,
                community_area = EXCLUDED.community_area, area_imputed = FALSE,
                geom = EXCLUDED.geom, updated_on = EXCLUDED.updated_on
            """
        )
        n = cur.rowcount
    conn.commit()
    return n


def impute_missing_areas(conn: psycopg.Connection) -> int:
    """Some incidents arrive with coordinates but no community area: fill via point-in-polygon."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE crimes c
            SET community_area = a.id, area_imputed = TRUE
            FROM community_areas a
            WHERE c.community_area IS NULL AND c.geom IS NOT NULL
              AND ST_Contains(a.geom, c.geom)
            """
        )
        n = cur.rowcount
    conn.commit()
    return n


def refresh_views(conn: psycopg.Connection) -> None:
    with conn.cursor() as cur:
        cur.execute("SELECT ispopulated FROM pg_matviews WHERE matviewname = 'crime_monthly'")
        populated = cur.fetchone()[0]
        # CONCURRENTLY keeps the API serving the old data while the refresh runs.
        cur.execute(
            "REFRESH MATERIALIZED VIEW CONCURRENTLY crime_monthly" if populated
            else "REFRESH MATERIALIZED VIEW crime_monthly"
        )
    conn.commit()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", default=os.getenv("START_DATE", "2019-01-01"))
    ap.add_argument("--full", action="store_true", help="reload the whole window, not just changes")
    args = ap.parse_args()

    conn = connect(os.environ["DATABASE_URL"])
    with conn.cursor() as cur:
        cur.execute("INSERT INTO etl_runs DEFAULT VALUES RETURNING id")
        run_id = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM community_areas")
        have_areas = cur.fetchone()[0] == 77
        cur.execute("SELECT max(updated_on) FROM crimes")
        last_update = cur.fetchone()[0]
    conn.commit()

    total = 0
    try:
        if not have_areas or args.full:
            load_areas(conn)

        since_d = date.fromisoformat(args.since)
        since = f"{since_d:%Y-%m-%d}T00:00:00"
        if last_update and not args.full:
            mode = "incremental"
            where = f"updated_on > '{last_update:%Y-%m-%dT%H:%M:%S}' AND date >= '{since}'"
            log.info("incremental load: %s", where)
            pages = crime_pages(where)
        else:
            mode = "full"
            log.info("full load since %s, one request per month", since_d)
            pages = crime_pages_parallel(month_windows(since_d, date.today()))

        for page in pages:
            total += upsert_page(conn, page)
            log.info("upserted %d rows so far", total)

        log.info("imputed community area for %d rows", impute_missing_areas(conn))
        log.info("refreshing materialized views")
        refresh_views(conn)

        with conn.cursor() as cur:
            cur.execute(
                "UPDATE etl_runs SET finished_at = now(), status = 'ok', mode = %s, rows_upserted = %s WHERE id = %s",
                (mode, total, run_id),
            )
        conn.commit()
        log.info("done: %d rows", total)
    except Exception as e:
        conn.rollback()
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE etl_runs SET finished_at = now(), status = 'failed', rows_upserted = %s, error = %s WHERE id = %s",
                (total, str(e)[:2000], run_id),
            )
        conn.commit()
        raise


if __name__ == "__main__":
    sys.exit(main())
