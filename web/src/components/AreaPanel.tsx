import { AreaDetail, fmt, pct, titleCase } from "../api";

export function AreaPanel({ d }: { d: AreaDetail }) {
  const ratio = d.rate_per_1k != null && d.city_rate_per_1k ? d.rate_per_1k / d.city_rate_per_1k : null;
  const brackets: [string, number][] = [
    ["< $25k", d.hh_under_25k],
    ["$25–50k", d.hh_25k_50k],
    ["$50–75k", d.hh_50k_75k],
    ["$75–125k", d.hh_75k_125k],
    ["> $125k", d.hh_over_125k],
  ];
  return (
    <div className="area-panel">
      <div className="stat-row">
        <Stat label="Incidents" value={fmt.format(d.incidents)} />
        <Stat
          label="Per 1,000 residents / yr"
          value={d.rate_per_1k?.toFixed(1) ?? "–"}
          sub={ratio ? `${ratio >= 1 ? ratio.toFixed(1) + "× " : Math.round(ratio * 100) + "% of "}city avg (${d.city_rate_per_1k})` : undefined}
        />
        <Stat label="Arrest rate" value={pct(d.arrest_rate)} />
      </div>
      <p className="muted small">
        Population {d.population ? fmt.format(d.population) : "unknown"} (ACS {d.acs_year})
        {d.rate_rank && ` · rank ${d.rate_rank} of ${d.areas_ranked} by rate`}
      </p>

      <h4>Household income</h4>
      <div className="income-bar" aria-label="Household income distribution">
        {brackets.map(([label, n], i) => (
          <div
            key={label}
            style={{ flex: n || 0.0001, background: `rgba(5, 150, 105, ${0.25 + i * 0.18})` }}
            title={`${label}: ${fmt.format(n)} households (${pct(n / d.households)})`}
          />
        ))}
      </div>
      <div className="income-labels">
        {brackets.map(([label]) => <span key={label}>{label}</span>)}
      </div>

      <h4>Most common incident types</h4>
      <ul className="type-list">
        {d.top_types.map((t) => (
          <li key={t.type}>
            <span>{titleCase(t.type)}</span>
            <span className="muted">{fmt.format(t.incidents)} · {pct(t.incidents / d.incidents)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}
