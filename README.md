# Chicago Crime Explorer

An interactive map and dashboard for **1.2+ million Chicago Police Department incident reports (2022–present, refreshed nightly)**, broken down by neighbourhood, time and offence type, with **population-normalised rates** and a clear account of what recorded-crime data can't tell you.

> **Live demo:** https://crime-explorer.onrender.com · **API docs:** https://crime-explorer-api.onrender.com/docs
>
> _Hosted on free tiers: if the app has been idle, the first load can take up to a minute while the server wakes up._

![screenshot](docs/screenshot.jpg)

## Features

- **Choropleth map** of Chicago's 77 community areas, by *incidents per 1,000 residents per year* or by raw count, with quantile colour classes
- **Street-level incidents:** zoom in and individual incidents in the viewport load through a PostGIS bounding-box query
- **Compare up to 3 neighbourhoods:** monthly trend lines, incident-type mix, household-income context
- **Day × hour heatmap** that flags the "unknown time → midnight" data-quality artefact instead of hiding it
- **Shareable views:** every filter is stored in the URL
- **"About the data" page** covering reporting bias, why rates beat counts, and why there is deliberately no "safety score"

## Architecture

```
 City of Chicago Data Portal (Socrata API)
        │  crimes · community-area boundaries · ACS demographics
        ▼
 ┌─────────────┐   COPY + upsert    ┌──────────────────────────┐
 │ ETL (Python) │ ─────────────────▶ │ PostgreSQL 16 + PostGIS  │
 │ full/incremental                  │  crimes (GiST, B-tree)   │
 └─────────────┘                    │  community_areas         │
                                    │  crime_monthly (mat view)│
                                    └────────────┬─────────────┘
                                                 │ psycopg pool
                                    ┌────────────▼─────────────┐
                                    │ FastAPI (typed, OpenAPI)  │
                                    └────────────┬─────────────┘
                                                 │ /api (nginx proxy)
                                    ┌────────────▼─────────────┐
                                    │ React + TypeScript        │
                                    │ Leaflet · Recharts        │
                                    └──────────────────────────┘
```

### Engineering decisions

| Decision | Why |
|---|---|
| **Materialized view** `crime_monthly` (area × type × month) | Map, trend and type queries read ~100k pre-aggregated rows instead of scanning ~2M raw incidents. It is refreshed `CONCURRENTLY`, so the API keeps serving during ETL. |
| **Raw-table queries only where needed** | Hour-of-day and street-level points can't be pre-aggregated by month, so they hit indexed raw rows instead. |
| **Month-sharded parallel extraction** | The portal serves deep `$offset` pages very slowly (about 3 min/page). Fetching one month per request on 4 threads cut a full load from about 2 h to minutes. |
| **Staging table + `COPY` + `ON CONFLICT` upsert** | Bulk-loads fast and makes re-runs idempotent. Incremental runs pull only rows whose `updated_on` changed. |
| **Point-in-polygon imputation** (`ST_Contains`) | Fills in missing community areas from coordinates, flagged with `area_imputed`. |
| **Fully parameterised SQL** with `NULL`-array "no filter" predicates | No string-built SQL, no injection surface. |
| **Annualised per-capita rates** | Rates stay comparable when the date range changes. |

## Running locally

Requires Docker Desktop.

```bash
docker compose up -d db                     # PostGIS (schema auto-created)
docker compose --profile etl run --rm etl   # load data (first run is a full load; later runs are incremental)
docker compose up -d api web                # API on :8000, app on :8080
```

Open http://localhost:8080, or http://localhost:8000/docs for the API.

Options: `START_DATE` sets the load window (default 2019-01-01, ~1.9M rows locally; the hosted demo uses 2022-01-01 to fit the free database tier). `SOCRATA_APP_TOKEN=...` (free from the portal) raises the API rate limit. `DB_PORT` changes the host port for Postgres (default 5434).

### Tests

```bash
docker compose exec api pytest -q
```

Unit tests cover filter parsing and validation. Integration tests check API invariants against the loaded database (e.g. the citywide trend total ≥ the sum of area totals).

### Frontend development (hot reload)

```bash
cd web && npm install && npm run dev        # Vite on :5173, proxies /api to :8000
```

## Deployment

| Piece | Host | Notes |
|---|---|---|
| Database | [Neon](https://neon.tech) (free) | Serverless Postgres with PostGIS; production keeps 2022 onwards (~300 MB) |
| API | Render free web service (Docker) | Sleeps when idle; the frontend shows a "waking up" message |
| Frontend | Render static site | `/api/*` is rewritten to the API, so it's same-origin with no CORS config |
| Data refresh | GitHub Actions cron | Nightly incremental ETL (`.github/workflows/etl.yml`) |

1. Create a Neon project, enable PostGIS, and apply the schema: `psql "$DATABASE_URL" -f db/init/001_schema.sql`
2. Initial load: `docker compose --profile etl run --rm -e DATABASE_URL="$DATABASE_URL" -e START_DATE=2022-01-01 etl`
3. Render → New → Blueprint → this repo, then paste `DATABASE_URL`
4. GitHub → Settings → Secrets → Actions: add `DATABASE_URL` for the nightly refresh

The liveness check (`/api/health`) deliberately doesn't query the database, so platform health checks don't keep the serverless database awake. `/api/ready` does check it.

## API

| Endpoint | Purpose |
|---|---|
| `GET /api/meta` | Date span, crime types, areas, last ETL run |
| `GET /api/areas/geojson` | Simplified community-area boundaries |
| `GET /api/areas/stats` | Per-area incidents, arrests, rate per 1,000 residents/yr |
| `GET /api/areas/{id}` | Area detail: demographics, rank, top types |
| `GET /api/trends` | Monthly series, citywide or per area |
| `GET /api/heatmap` | Day-of-week × hour counts |
| `GET /api/types` | Top incident types |
| `GET /api/incidents?bbox=` | Individual incidents in a map viewport |

Common filters: `start`, `end` (`YYYY-MM`, inclusive), repeatable `type` and `area`.

## Data & limitations

Sources: City of Chicago Data Portal, datasets `ijzp-q8t2` (Crimes 2001–present), `igwz-8jzy` (community area boundaries) and `7umk-8dtw` (ACS 5-year by community area).

Recorded crime reflects reporting behaviour and police deployment as well as offending. The app treats rates as prompts for questions, not as rankings of "safe" or "unsafe" places. See the in-app **About the data** panel.

## Roadmap

- Scheduled nightly incremental ETL (GitHub Actions cron or a small scheduler container)
- Year-over-year change map
- Response caching (Redis) and rate limiting on public endpoints
- Deploy: managed Postgres (Neon/Supabase with PostGIS) + Render/Fly.io
