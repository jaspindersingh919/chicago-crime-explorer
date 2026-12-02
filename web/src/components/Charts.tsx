import { useMemo } from "react";
import {
  Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { Heatmap, TrendSeries, TypeCount, fmt, monthLabel, pct, titleCase } from "../api";
import { SERIES_COLORS } from "./MapView";

const CITY_COLOR = "#6b7280";

export function TrendChart({ series }: { series: TrendSeries[] }) {
  const rows = useMemo(() => {
    const byMonth = new Map<string, Record<string, number | string | boolean>>();
    for (const s of series)
      for (const p of s.points) {
        const row = byMonth.get(p.month) ?? { month: p.month, partial: p.partial };
        row[s.key] = p.incidents;
        byMonth.set(p.month, row);
      }
    return [...byMonth.values()];
  }, [series]);
  const hasPartial = rows.some((r) => r.partial);

  return (
    <>
      <ResponsiveContainer width="100%" height={220}>
        <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--grid)" vertical={false} />
          <XAxis dataKey="month" tickFormatter={monthLabel} tick={{ fontSize: 11 }} minTickGap={24} stroke="var(--muted)" />
          <YAxis tickFormatter={(v) => fmt.format(v)} tick={{ fontSize: 11 }} width={52} stroke="var(--muted)" />
          <Tooltip
            labelFormatter={(m, p) => monthLabel(String(m)) + (p?.[0]?.payload?.partial ? " (partial)" : "")}
            formatter={(v, key) => [fmt.format(Number(v)), series.find((s) => s.key === String(key))?.name ?? String(key)]}
            contentStyle={{ background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 8 }}
          />
          {series.map((s, i) => (
            <Line
              key={s.key}
              dataKey={s.key}
              stroke={s.key === "citywide" ? CITY_COLOR : SERIES_COLORS[i]}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
      <div className="series-legend">
        {series.map((s, i) => (
          <span key={s.key}>
            <i style={{ background: s.key === "citywide" ? CITY_COLOR : SERIES_COLORS[i] }} />
            {s.name}
          </span>
        ))}
      </div>
      {hasPartial && <p className="note">The most recent month is incomplete: the city publishes incidents with about a 7-day lag.</p>}
    </>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DOW_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Postgres dow: 0 = Sunday

export function HeatmapGrid({ data }: { data: Heatmap }) {
  const grid = new Map(data.cells.map((c) => [`${c.dow}-${c.hour}`, c.incidents]));
  // Exclude the 00:00 column from the colour scale: it's inflated by "time unknown" entries.
  const max = Math.max(1, ...data.cells.filter((c) => c.hour !== 0).map((c) => c.incidents));
  return (
    <>
      <div className="heatmap" role="table" aria-label="Incidents by day of week and hour">
        <div />
        {Array.from({ length: 24 }, (_, h) => (
          <div key={h} className="hm-hour">{h % 3 === 0 ? (h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`) : ""}</div>
        ))}
        {DOW_ORDER.map((dow, i) => (
          <Row key={dow} label={DAYS[i]}>
            {Array.from({ length: 24 }, (_, h) => {
              const n = grid.get(`${dow}-${h}`) ?? 0;
              const t = Math.min(1, n / max);
              return (
                <div
                  key={h}
                  className="hm-cell"
                  title={`${DAYS[i]} ${h}:00–${h}:59 · ${fmt.format(n)} incidents`}
                  style={{ background: `rgba(106, 81, 163, ${0.06 + t * 0.94})` }}
                />
              );
            })}
          </Row>
        ))}
      </div>
      {data.midnight_share > 0.03 && (
        <p className="note">
          {pct(data.midnight_share)} of these incidents are timestamped exactly 12:00 a.m. Many are reports where the
          time is unknown, so the midnight column overstates real midnight activity and is left out of the colour scale.
        </p>
      )}
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <div className="hm-day">{label}</div>
      {children}
    </>
  );
}

export function TypeBars({ data, onPick }: { data: TypeCount[]; onPick: (t: string) => void }) {
  const rows = data.map((d) => ({ ...d, label: titleCase(d.type) }));
  return (
    <ResponsiveContainer width="100%" height={Math.max(120, rows.length * 26)}>
      <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 16, bottom: 0, left: 0 }}>
        <XAxis type="number" hide />
        <YAxis type="category" dataKey="label" width={150} tick={{ fontSize: 11 }} stroke="var(--muted)" />
        <Tooltip
          cursor={{ fill: "var(--hover)" }}
          formatter={(v: number, _k, p) => [`${fmt.format(v)} (arrest rate ${pct(p.payload.arrests / v)})`, "Incidents"]}
          contentStyle={{ background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 8 }}
        />
        <Bar dataKey="incidents" fill="#6a51a3" radius={[0, 4, 4, 0]} cursor="pointer" onClick={(d) => {
          const t = (d as unknown as { payload?: TypeCount }).payload?.type;
          if (t) onPick(t);
        }} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}
