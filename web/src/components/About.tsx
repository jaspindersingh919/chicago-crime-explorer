export function About({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="about-title" onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
        <h2 id="about-title">Read this first: what this data can and can't tell you</h2>

        <h3>What it is</h3>
        <p>
          Every incident reported to the Chicago Police Department and published on the City of Chicago Data Portal,
          refreshed incrementally. Neighbourhoods are the city's 77 official community areas. Population and household
          income come from the American Community Survey (5-year estimates).
        </p>

        <h3>Recorded crime is not all crime</h3>
        <p>
          These are <em>reported</em> incidents. Some offences, like sexual assault and domestic violence, are heavily
          under-reported. Others, like narcotics and weapons violations, mostly show up when police go looking for them.
          So differences between areas partly reflect <strong>where police patrol</strong> and{" "}
          <strong>how willing residents are to report</strong>, not only how much crime happens.
        </p>

        <h3>Why rates, not counts</h3>
        <p>
          Raw counts make big or busy areas look worse. The Loop has huge daytime and visitor populations but relatively few
          residents, so even its <em>per-resident</em> rate overstates the risk to any one person there. Treat rates as a
          starting point for questions, not a ranking of "safe" and "unsafe" places. This tool deliberately has no
          safety score.
        </p>

        <h3>Correlation is not causation</h3>
        <p>
          The income panel is there for context. Higher recorded crime in lower-income areas tells you nothing about any
          individual resident, and it is shaped by decades of disinvestment, segregation and policing decisions.
        </p>

        <h3>Other caveats</h3>
        <ul>
          <li>Locations are shifted to the block level by the city to protect privacy.</li>
          <li>Many incidents with an unknown time are stamped 12:00 a.m., which inflates the midnight hour.</li>
          <li>Each incident is counted once under its primary type. Records are reclassified as investigations progress.</li>
          <li>The latest month is partial, because data is published with roughly a 7-day lag.</li>
        </ul>
      </div>
    </div>
  );
}
