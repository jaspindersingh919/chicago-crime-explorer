import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { CircleMarker, GeoJSON, MapContainer, Popup, TileLayer, useMapEvents } from "react-leaflet";
import type { FeatureCollection } from "geojson";
import { AreaStat, FilterState, Incident, fmt, query, titleCase, useFetch } from "../api";

export type Metric = "rate" | "count";

// ColorBrewer "Purples" (7 classes): sequential, colour-blind safe, and deliberately not
// red, so the map doesn't read as a "danger" map.
const PALETTE = ["#f2f0f7", "#dadaeb", "#bcbddc", "#9e9ac8", "#807dba", "#6a51a3", "#4a1486"];
export const SERIES_COLORS = ["#2563eb", "#d97706", "#059669"];

/** Quantile breaks: crime counts are heavily skewed, so equal-interval bins would put
 *  almost every area in the lightest class. */
function quantileBreaks(values: number[], k: number) {
  const v = [...values].sort((a, b) => a - b);
  return Array.from({ length: k - 1 }, (_, i) => v[Math.floor(((i + 1) / k) * (v.length - 1))]);
}

const valueOf = (s: AreaStat | undefined, metric: Metric) =>
  s == null ? null : metric === "rate" ? s.rate_per_1k : s.incidents;

interface Props {
  geojson: FeatureCollection | null;
  stats: AreaStat[] | null;
  metric: Metric;
  selected: number[];
  filters: FilterState;
  onSelect: (id: number) => void;
}

export function MapView({ geojson, stats, metric, selected, filters, onSelect }: Props) {
  const byId = useMemo(() => new Map((stats ?? []).map((s) => [s.id, s])), [stats]);
  const breaks = useMemo(() => {
    const vals = (stats ?? []).map((s) => valueOf(s, metric)).filter((v): v is number => v != null);
    return vals.length ? quantileBreaks(vals, PALETTE.length) : [];
  }, [stats, metric]);

  const colorFor = (v: number | null) => {
    if (v == null) return "#e5e7eb";
    const i = breaks.findIndex((b) => v <= b);
    return PALETTE[i === -1 ? PALETTE.length - 1 : i];
  };

  // Leaflet layers are imperative: keep the latest props in a ref so the handlers
  // bound once in onEachFeature always see current data.
  const [streetLevel, setStreetLevel] = useState(false);
  const fillOpacity = streetLevel ? 0.12 : 0.78; // fade the choropleth so streets + points show
  const latest = useRef({ byId, metric, onSelect, fillOpacity });
  latest.current = { byId, metric, onSelect, fillOpacity };
  const layerRef = useRef<L.GeoJSON | null>(null);

  useEffect(() => {
    layerRef.current?.setStyle((feature) => {
      const id = feature?.properties.id as number;
      const sel = selected.indexOf(id);
      return {
        fillColor: colorFor(valueOf(byId.get(id), metric)),
        fillOpacity,
        color: sel >= 0 ? SERIES_COLORS[sel] : "#ffffff",
        weight: sel >= 0 ? 3.5 : 0.8,
      };
    });
    layerRef.current?.eachLayer((l) => {
      const id = (l as L.Path & { feature: GeoJSON.Feature }).feature.properties?.id;
      if (selected.includes(id)) (l as L.Path).bringToFront();
    });
  });

  return (
    <div className="map-wrap">
      <MapContainer center={[41.835, -87.68]} zoom={11} minZoom={10} maxZoom={18} className="map">
        <TileLayer
          attribution="Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors"
          url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"
          maxNativeZoom={16}
        />
        {geojson && (
          <GeoJSON
            data={geojson}
            ref={layerRef}
            onEachFeature={(feature, layer) => {
              const id = feature.properties.id as number;
              layer.bindTooltip(
                () => {
                  const s = latest.current.byId.get(id);
                  if (!s) return feature.properties.name;
                  return `<strong>${s.name}</strong><br/>${fmt.format(s.incidents)} incidents` +
                    (s.rate_per_1k != null ? `<br/>${s.rate_per_1k} per 1,000 residents / yr` : "") +
                    (s.population ? `<br/><span class="muted">pop. ${fmt.format(s.population)}</span>` : "");
                },
                { sticky: true },
              );
              layer.on({
                click: () => latest.current.onSelect(id),
                mouseover: (e) => (e.target as L.Path).setStyle({ fillOpacity: latest.current.fillOpacity + 0.15 }),
                mouseout: (e) => (e.target as L.Path).setStyle({ fillOpacity: latest.current.fillOpacity }),
              });
            }}
          />
        )}
        <IncidentLayer filters={filters} onStreetLevel={setStreetLevel} />
      </MapContainer>
      <Legend breaks={breaks} metric={metric} streetLevel={streetLevel} />
    </div>
  );
}

function Legend({ breaks, metric, streetLevel }: { breaks: number[]; metric: Metric; streetLevel: boolean }) {
  if (streetLevel)
    return (
      <div className="legend">
        <div className="legend-title">Individual incidents (most recent 1,500 in view)</div>
        <div className="legend-points">
          <span><i style={{ background: "#059669" }} />Arrest made</span>
          <span><i style={{ background: "#f59e0b" }} />No arrest recorded</span>
        </div>
        <div className="legend-hint">Locations are shifted to block level by the city</div>
      </div>
    );
  if (!breaks.length) return null;
  const f = (v: number) => (metric === "rate" ? v.toFixed(0) : fmt.format(Math.round(v)));
  return (
    <div className="legend">
      <div className="legend-title">
        {metric === "rate" ? "Incidents per 1,000 residents / yr" : "Total incidents"}
      </div>
      <div className="legend-scale">
        {PALETTE.map((c, i) => (
          <div key={c} className="legend-step">
            <span style={{ background: c }} />
            <small>{i === 0 ? `≤ ${f(breaks[0])}` : i === PALETTE.length - 1 ? `> ${f(breaks[i - 1])}` : f(breaks[i])}</small>
          </div>
        ))}
      </div>
      <div className="legend-hint">Zoom in to see individual incidents</div>
    </div>
  );
}

/** At street-level zoom, show individual incidents in the viewport (bbox query on a GiST index). */
function IncidentLayer({ filters, onStreetLevel }: { filters: FilterState; onStreetLevel: (v: boolean) => void }) {
  const [bbox, setBbox] = useState<string | null>(null);
  const map = useMapEvents({
    moveend: () => update(),
    zoomend: () => update(),
  });
  function update() {
    onStreetLevel(map.getZoom() >= 15);
    if (map.getZoom() < 15) return setBbox(null);
    const b = map.getBounds();
    setBbox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(4)).join(","));
  }
  const { data } = useFetch<{ truncated: boolean; incidents: Incident[] }>(
    bbox ? `/api/incidents?${query(filters, { bbox, limit: 1500 })}` : null,
  );
  if (!bbox || !data) return null;
  return (
    <>
      {data.incidents.map((i) => (
        <CircleMarker
          key={i.id}
          center={[i.lat, i.lon]}
          radius={5}
          pathOptions={{ color: "#1f2937", weight: 1, fillColor: i.arrest ? "#059669" : "#f59e0b", fillOpacity: 0.85 }}
        >
          <Popup>
            <strong>{titleCase(i.primary_type)}</strong>
            <br />
            {titleCase(i.description)}
            <br />
            {new Date(i.occurred_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}
            {i.location_description && (
              <>
                <br />
                {titleCase(i.location_description)}
              </>
            )}
            <br />
            {i.arrest ? "Arrest made" : "No arrest recorded"}
          </Popup>
        </CircleMarker>
      ))}
    </>
  );
}
