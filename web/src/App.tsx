import { useEffect, useMemo, useState } from "react";
import type { FeatureCollection } from "geojson";
import {
  AreaDetail, AreaStat, FilterState, Heatmap, Meta, TrendSeries, TypeCount, fmt, query, titleCase, useFetch,
} from "./api";
import { MapView, Metric, SERIES_COLORS } from "./components/MapView";
import { HeatmapGrid, TrendChart, TypeBars } from "./components/Charts";
import { AreaPanel } from "./components/AreaPanel";
import { About } from "./components/About";

const MAX_COMPARE = 3;

function addMonths(ym: string, n: number) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

/** Filters live in the URL so any view can be shared or bookmarked. */
function readUrl() {
  const p = new URLSearchParams(location.search);
  return {
    start: p.get("start"),
    end: p.get("end"),
    types: p.getAll("type"),
    areas: p.getAll("area").map(Number).filter((n) => n >= 1 && n <= 77).slice(0, MAX_COMPARE),
    metric: (p.get("metric") === "count" ? "count" : "rate") as Metric,
  };
}

export default function App() {
  const initial = useMemo(readUrl, []);
  const meta = useFetch<Meta>("/api/meta");
  const geo = useFetch<FeatureCollection>("/api/areas/geojson");

  const [filters, setFilters] = useState<FilterState | null>(null);
  const [selected, setSelected] = useState<number[]>(initial.areas);
  const [metric, setMetric] = useState<Metric>(initial.metric);
  const [showAbout, setShowAbout] = useState(false);

  // Default window: the last 12 complete months.
  useEffect(() => {
    if (!meta.data || filters) return;
    const lastFull = addMonths(meta.data.max_month.slice(0, 7), -1);
    setFilters({
      start: initial.start ?? addMonths(lastFull, -11),
      end: initial.end ?? lastFull,
      types: initial.types,
    });
  }, [meta.data, filters, initial]);

  useEffect(() => {
    if (!filters) return;
    const qs = query(filters, { area: selected, ...(metric === "count" ? { metric } : {}) });
    history.replaceState(null, "", `?${qs}`);
  }, [filters, selected, metric]);

  const q = filters ? query(filters) : null;
  const qa = filters ? query(filters, { area: selected }) : null;
  const stats = useFetch<AreaStat[]>(q && `/api/areas/stats?${q}`);
  const trends = useFetch<TrendSeries[]>(qa && `/api/trends?${qa}`);
  const heat = useFetch<Heatmap>(qa && `/api/heatmap?${qa}`);
  const types = useFetch<TypeCount[]>(qa && `/api/types?${qa}&limit=10`);
  const focus = selected[selected.length - 1];
  const detail = useFetch<AreaDetail>(filters && focus ? `/api/areas/${focus}?${q}` : null);

  const toggleArea = (id: number) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id].slice(-MAX_COMPARE)));
  const toggleType = (t: string) =>
    setFilters((f) => f && { ...f, types: f.types.includes(t) ? f.types.filter((x) => x !== t) : [...f.types, t] });

  const names = useMemo(() => new Map(meta.data?.areas.map((a) => [a.id, a.name])), [meta.data]);
  const total = stats.data?.reduce((n, s) => n + s.incidents, 0);
  const scope = selected.length ? selected.map((id) => names.get(id)).join(", ") : "all of Chicago";

  if (meta.error) return <div className="fatal">Couldn't reach the API: {meta.error}</div>;
  if (!meta.data || !filters) return <Waking />;
  const m = meta.data;

  return (
    <div className="app">
      <header>
        <div className="brand">
          <h1>Chicago Crime Explorer</h1>
          <p>
            {fmt.format(m.total)} reported incidents since {new Date(m.min_month).getUTCFullYear()} · updated{" "}
            {new Date(m.latest_incident).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
          </p>
        </div>
        <button className="about-btn" onClick={() => setShowAbout(true)}>About the data</button>
      </header>

      <section className="controls" aria-label="Filters">
        <label>
          From
          <input type="month" value={filters.start} min={m.min_month.slice(0, 7)} max={filters.end}
            onChange={(e) => e.target.value && setFilters({ ...filters, start: e.target.value })} />
        </label>
        <label>
          To
          <input type="month" value={filters.end} min={filters.start} max={m.max_month.slice(0, 7)}
            onChange={(e) => e.target.value && setFilters({ ...filters, end: e.target.value })} />
        </label>
        <div className="seg" role="group" aria-label="Map metric">
          <button className={metric === "rate" ? "on" : ""} onClick={() => setMetric("rate")}>Per 1,000 residents</button>
          <button className={metric === "count" ? "on" : ""} onClick={() => setMetric("count")}>Total count</button>
        </div>
        <div className="chips" role="group" aria-label="Crime types">
          <button className={`chip ${filters.types.length === 0 ? "on" : ""}`} onClick={() => setFilters({ ...filters, types: [] })}>
            All types
          </button>
          {m.types.slice(0, 12).map((t) => (
            <button key={t.name} className={`chip ${filters.types.includes(t.name) ? "on" : ""}`} onClick={() => toggleType(t.name)}>
              {titleCase(t.name)}
            </button>
          ))}
        </div>
      </section>

      <main>
        <MapView geojson={geo.data} stats={stats.data} metric={metric} selected={selected} filters={filters} onSelect={toggleArea} />

        <aside>
          <div className="summary">
            <strong>{total != null ? fmt.format(total) : "…"}</strong> incidents
            {filters.types.length > 0 && <> of {filters.types.map(titleCase).join(", ")}</>} citywide in the selected period.
            {selected.length === 0 && <span className="muted"> Click up to {MAX_COMPARE} neighbourhoods on the map to compare them.</span>}
          </div>

          {selected.length > 0 && (
            <div className="selected">
              {selected.map((id, i) => (
                <span key={id} className="pill" style={{ borderColor: SERIES_COLORS[i] }}>
                  <i style={{ background: SERIES_COLORS[i] }} />
                  {names.get(id)}
                  <button onClick={() => toggleArea(id)} aria-label={`Remove ${names.get(id)}`}>×</button>
                </span>
              ))}
              <button className="link" onClick={() => setSelected([])}>Clear</button>
            </div>
          )}

          {focus && (
            <Card title={names.get(focus) ?? ""} loading={detail.loading}>
              {detail.data && <AreaPanel d={detail.data} />}
            </Card>
          )}

          <Card title="Trend by month" subtitle={selected.length ? "Selected neighbourhoods" : "Citywide"} loading={trends.loading}>
            {trends.data && <TrendChart series={trends.data} />}
          </Card>

          <Card title="When incidents are reported to occur" subtitle={scope} loading={heat.loading}>
            {heat.data && <HeatmapGrid data={heat.data} />}
          </Card>

          <Card title="Top incident types" subtitle={`${scope} · click a bar to filter`} loading={types.loading}>
            {types.data && <TypeBars data={types.data} onPick={toggleType} />}
          </Card>

          <footer>
            Data: City of Chicago Data Portal (CPD incidents, community areas, ACS 5-year). Built with FastAPI, PostGIS, React and
            Leaflet.
          </footer>
        </aside>
      </main>

      {showAbout && <About onClose={() => setShowAbout(false)} />}
    </div>
  );
}

/** Free hosting sleeps when idle; explain a slow first load instead of showing a blank page. */
function Waking() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 2500);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="fatal">
      <p>Loading Chicago Crime Explorer…</p>
      {slow && <p className="small">The server sleeps when idle on free hosting. Waking it can take up to a minute.</p>}
    </div>
  );
}

function Card(props: { title: string; subtitle?: string; loading?: boolean; children: React.ReactNode }) {
  return (
    <section className={`card ${props.loading ? "loading" : ""}`}>
      <h3>{props.title}</h3>
      {props.subtitle && <div className="card-sub">{props.subtitle}</div>}
      {props.children}
    </section>
  );
}
