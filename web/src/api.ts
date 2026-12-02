import { useEffect, useState } from "react";

export interface FilterState {
  start: string; // YYYY-MM
  end: string; // YYYY-MM
  types: string[];
}

export interface Meta {
  min_month: string;
  max_month: string;
  latest_incident: string;
  total: number;
  types: { name: string; incidents: number }[];
  areas: { id: number; name: string; population: number | null }[];
  last_etl: { finished_at: string; mode: string; rows_upserted: number } | null;
}

export interface AreaStat {
  id: number;
  name: string;
  population: number | null;
  incidents: number;
  arrests: number;
  rate_per_1k: number | null;
  arrest_rate: number | null;
}

export interface TrendSeries {
  key: string;
  name: string;
  points: { month: string; incidents: number; partial: boolean }[];
}

export interface TypeCount {
  type: string;
  incidents: number;
  arrests: number;
}

export interface Heatmap {
  cells: { dow: number; hour: number; incidents: number }[];
  total: number;
  midnight_share: number;
}

export interface AreaDetail extends AreaStat {
  acs_year: number;
  households: number;
  share_hh_under_25k: number | null;
  hh_under_25k: number;
  hh_25k_50k: number;
  hh_50k_75k: number;
  hh_75k_125k: number;
  hh_over_125k: number;
  rate_rank: number | null;
  areas_ranked: number;
  city_rate_per_1k: number | null;
  top_types: TypeCount[];
}

export interface Incident {
  id: number;
  occurred_at: string;
  primary_type: string;
  description: string;
  location_description: string | null;
  arrest: boolean;
  lon: number;
  lat: number;
}

export function query(f: FilterState, extra: Record<string, string | number | number[]> = {}) {
  const p = new URLSearchParams({ start: f.start, end: f.end });
  f.types.forEach((t) => p.append("type", t));
  for (const [k, v] of Object.entries(extra)) {
    if (Array.isArray(v)) v.forEach((x) => p.append(k, String(x)));
    else p.set(k, String(v));
  }
  return p.toString();
}

/** Fetch JSON for `url`; aborts the previous request when the url changes. null url = skip. */
export function useFetch<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!url) {
      setData(null);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    fetch(url, { signal: ctrl.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => null))?.detail ?? r.statusText);
        return r.json() as Promise<T>;
      })
      .then((d) => {
        setData(d);
        setLoading(false);
      })
      .catch((e: Error) => {
        if (e.name === "AbortError") return;
        setError(e.message);
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [url]);

  return { data, error, loading };
}

export const fmt = new Intl.NumberFormat("en-US");
export const pct = (v: number | null | undefined) => (v == null ? "–" : `${(v * 100).toFixed(1)}%`);
export const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
export const monthLabel = (iso: string) =>
  new Date(iso.slice(0, 7) + "-15").toLocaleDateString("en-US", { month: "short", year: "2-digit" });
