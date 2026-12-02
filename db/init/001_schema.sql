-- Chicago Crime Explorer schema
CREATE EXTENSION IF NOT EXISTS postgis;

-- 77 official Chicago community areas, with ACS population + income context.
CREATE TABLE IF NOT EXISTS community_areas (
    id                  SMALLINT PRIMARY KEY,
    name                TEXT NOT NULL,
    population          INTEGER,
    acs_year            SMALLINT,
    hh_under_25k        INTEGER,
    hh_25k_50k          INTEGER,
    hh_50k_75k          INTEGER,
    hh_75k_125k         INTEGER,
    hh_over_125k        INTEGER,
    geom                geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS community_areas_geom_idx ON community_areas USING GIST (geom);

-- One row per reported incident (Chicago Police Department, via the city data portal).
CREATE TABLE IF NOT EXISTS crimes (
    id                    BIGINT PRIMARY KEY,
    case_number           TEXT,
    occurred_at           TIMESTAMP NOT NULL,
    primary_type          TEXT NOT NULL,
    description           TEXT,
    location_description  TEXT,
    arrest                BOOLEAN NOT NULL DEFAULT FALSE,
    domestic              BOOLEAN NOT NULL DEFAULT FALSE,
    community_area        SMALLINT REFERENCES community_areas (id),
    area_imputed          BOOLEAN NOT NULL DEFAULT FALSE,  -- true when we filled the area from coordinates
    geom                  geometry(Point, 4326),
    updated_on            TIMESTAMP
);
-- Only two secondary indexes: most reads go through crime_monthly. Composite (type, time) and
-- (area, time) indexes were measured and dropped: they cost 183 MB for ~30 ms on the heatmap.
CREATE INDEX IF NOT EXISTS crimes_occurred_at_idx   ON crimes (occurred_at);
CREATE INDEX IF NOT EXISTS crimes_geom_idx          ON crimes USING GIST (geom);

-- Pre-aggregated monthly counts: powers the map, trends and type breakdowns
-- without scanning ~2M raw rows on every request.
CREATE MATERIALIZED VIEW IF NOT EXISTS crime_monthly AS
SELECT
    community_area,
    primary_type,
    date_trunc('month', occurred_at)::date AS month,
    count(*)::int                          AS incidents,
    count(*) FILTER (WHERE arrest)::int    AS arrests,
    count(*) FILTER (WHERE domestic)::int  AS domestic
FROM crimes
GROUP BY 1, 2, 3
WITH NO DATA;
CREATE UNIQUE INDEX IF NOT EXISTS crime_monthly_pk
    ON crime_monthly (month, primary_type, community_area);

CREATE TABLE IF NOT EXISTS etl_runs (
    id             SERIAL PRIMARY KEY,
    started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at    TIMESTAMPTZ,
    mode           TEXT,
    rows_upserted  INTEGER,
    status         TEXT NOT NULL DEFAULT 'running',
    error          TEXT
);
