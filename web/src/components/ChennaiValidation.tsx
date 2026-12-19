import { fmt } from '../lib/explain';
import { ModeBadge, Section } from './ui';

const pct = (x: number | null | undefined, d = 0) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
const f1 = (x: number | null | undefined) => fmt(x, 1);

/** Plain-language conclusions derived from the metrics, so they can never disagree with the table. */
function findings(c: any): string[] {
  const out: string[] = [];
  const m = c.metrics, b = c.baselineMetrics, d = c.decision;
  if (m.mae != null && b.mae != null) out.push(m.mae < b.mae ? `Value error: MAE ${f1(m.mae)} vs ${f1(b.mae)} for nearest-station (${(100 * (1 - m.mae / b.mae)).toFixed(0)}% lower).` : `Value error: MAE ${f1(m.mae)} is NOT better than nearest-station (${f1(b.mae)}).`);
  if (m.bias != null && Math.abs(m.bias) >= 3) out.push(`The estimate is biased ${m.bias < 0 ? 'low' : 'high'} by ${f1(Math.abs(m.bias))} µg/m³ on average.`);
  if (m.coverage != null && m.coverage < 0.9) out.push(`The nominal 95% interval contained the held-out reading only ${pct(m.coverage)} of the time: intervals are too narrow.`);
  if (d.engineAccuracyOnDecided != null && d.baselineAccuracyOnSameRows != null) out.push(d.engineAccuracyOnDecided > d.baselineAccuracyOnSameRows + 0.005 ? `Abstaining helped: when it decided it was more accurate than nearest-station on the same cases (${pct(d.engineAccuracyOnDecided, 1)} vs ${pct(d.baselineAccuracyOnSameRows, 1)}).` : `Abstaining did NOT make decisions more accurate than nearest-station on the cases it decided (${pct(d.engineAccuracyOnDecided, 1)} vs ${pct(d.baselineAccuracyOnSameRows, 1)}); the abstention benefit is not demonstrated by this data.`);
  if (d.wrongGo > d.wrongNoGo) out.push(`Errors are one-sided: ${d.wrongGo} wrong GO vs ${d.wrongNoGo} wrong NO-GO.`);
  return out;
}

/** Real Chennai validation results. Always labelled as Chennai; never presented as Vellore validation. */
export default function ChennaiValidation({ data }: { data: any }) {
  const primary = data.results.find((r: any) => r.policy === data.primaryPolicy) ?? data.results[0];
  const cal = primary.validation?.calibratedParamsOnTest, def = primary.validation?.defaultParamsOnTest;
  const s = data.suitability;
  return (
    <div className="space-y-5">
      <section className="panel p-5" style={{ borderColor: '#60a5fa' }}>
        <div className="flex flex-wrap items-center gap-2">
          <ModeBadge kind="VALIDATED" text="Chennai, not Vellore" />
          <span className="chip muted">real data · {data.provenance.split('(')[0].trim()}</span>
        </div>
        <h2 className="mt-3 text-xl font-bold tracking-tight">Chennai external validation</h2>
        <p className="muted mt-1 text-sm">
          Time-aligned leave-one-station-out backtest with a temporal holdout on real CPCB/TNPCB reference-monitor data from Chennai.
          It tests whether the estimator transfers between real stations. <b>It does not validate FIELDWISE in Vellore</b>, which has only two physical monitoring sites.
        </p>
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-4">
          <div><dt className="muted text-xs">Window</dt><dd>{data.dataset.window.fromUtc.slice(0, 10)} → {data.dataset.window.toUtc.slice(0, 10)}</dd></div>
          <div><dt className="muted text-xs">Distinct sites</dt><dd>{s.distinctSites} <span className="muted">({s.sparseSensors} too sparse to count)</span></dd></div>
          <div><dt className="muted text-xs">Hours with ≥3 sites reporting</dt><dd>{s.alignedHours3} · train {s.trainAligned} / test {s.testAligned}</dd></div>
          <div><dt className="muted text-xs">Suitability (checked fresh)</dt><dd>{String(s.classification).toUpperCase()}</dd></div>
        </dl>
      </section>

      {cal && (
        <Section title="Headline result (primary QC policy, calibrated on the first 70 %, tested on the last 30 %)" hint={`Primary policy "${primary.policy}" was fixed before running. n = ${cal.metrics.n} held-out predictions.`}>
          <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-left text-sm">
            <thead className="muted text-xs"><tr><th className="py-1">Held-out estimate error (µg/m³)</th><th>FIELDWISE</th><th>Nearest station</th></tr></thead>
            <tbody>
              <tr className="border-t border-white/5"><td className="py-1">MAE</td><td className="font-semibold">{f1(cal.metrics.mae)}</td><td>{f1(cal.baselineMetrics.mae)}</td></tr>
              <tr className="border-t border-white/5"><td className="py-1">RMSE</td><td className="font-semibold">{f1(cal.metrics.rmse)}</td><td>{f1(cal.baselineMetrics.rmse)}</td></tr>
              <tr className="border-t border-white/5"><td className="py-1">Bias (estimate − truth)</td><td className="font-semibold" style={{ color: 'var(--abstain)' }}>{f1(cal.metrics.bias)}</td><td>{f1(cal.baselineMetrics.bias)}</td></tr>
              <tr className="border-t border-white/5"><td className="py-1">Interval coverage (nominal 95 %)</td><td className="font-semibold" style={{ color: 'var(--abstain)' }}>{pct(cal.metrics.coverage)}</td><td className="muted">n/a</td></tr>
            </tbody></table></div>
          <div className="mt-4 rounded-lg border border-white/10 p-3 text-sm">
            <div className="muted mb-1 text-xs font-medium">Decision level (line {60} µg/m³, GO vs NO-GO)</div>
            Abstained on <b>{pct(cal.decision.abstainRate)}</b> of cases. When it decided, it agreed with the held-out sensor <b>{pct(cal.decision.engineAccuracyOnDecided, 1)}</b> of the time, versus <b>{pct(cal.decision.baselineAccuracyOnSameRows, 1)}</b> for "nearest station" on the same cases.
            It said GO when the held-out reading was above the line {cal.decision.wrongGo} times and NO-GO when it was below {cal.decision.wrongNoGo} times.
          </div>
          <div className="mt-3 rounded-lg border p-3 text-sm" style={{ borderColor: 'var(--abstain)' }}>
            <b style={{ color: 'var(--abstain)' }}>What this data shows (generated from the numbers above):</b>
            <ul className="mt-1 list-disc space-y-1 pl-5">{findings(cal).map((t) => <li key={t}>{t}</li>)}</ul>
          </div>
          {def && <p className="muted mt-3 text-xs">With the uncalibrated default parameters: MAE {f1(def.metrics.mae)}, bias {f1(def.metrics.bias)}, coverage {pct(def.metrics.coverage)}. Calibration chose {primary.validation.calibratedHeterogeneity} heterogeneity{(primary.validation.calibratedParams.spaceRel >= 0.2 || primary.validation.calibratedParams.timeRel >= 0.3) ? '; at least one fitted parameter sits at the edge of the search grid, so the grid may be too narrow' : ''}.</p>}
        </Section>
      )}

      <Section title="Quality-control policy comparison" hint="Same backtest under four policies. Thresholds and reasons are documented in docs/DATA_FINDINGS.md.">
        <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs">
          <thead className="muted"><tr><th className="py-1">Policy</th><th>Retained / input</th><th>Flagged kept</th><th>Excluded</th><th>MAE</th><th>RMSE</th><th>Bias</th><th>Coverage</th><th>Abstain</th><th>Acc. decided</th><th>Nearest-station acc.</th></tr></thead>
          <tbody>
            {data.results.map((r: any) => { const c = r.validation?.calibratedParamsOnTest; return (
              <tr key={r.policy} className="border-t border-white/5" style={r.policy === data.primaryPolicy ? { background: 'rgba(96,165,250,.08)' } : undefined}>
                <td className="py-1 font-medium">{r.policy}{r.policy === data.primaryPolicy ? ' ★' : ''}</td><td>{r.counts.retained} / {r.counts.input}</td><td>{r.counts.flaggedRetained}</td><td>{r.counts.excluded + r.counts.staggeredDropped}</td>
                <td>{f1(c?.metrics.mae)}</td><td>{f1(c?.metrics.rmse)}</td><td>{f1(c?.metrics.bias)}</td><td>{pct(c?.metrics.coverage)}</td><td>{pct(c?.decision.abstainRate)}</td><td>{pct(c?.decision.engineAccuracyOnDecided, 1)}</td><td>{pct(c?.decision.baselineAccuracyOnSameRows, 1)}</td>
              </tr>); })}
          </tbody></table></div>
        <p className="muted mt-2 text-[11px]">★ primary policy, chosen before the results were seen.</p>
      </Section>

      {cal && (
        <Section title="Error by distance and data age" hint="Short-distance results are optimistic: some Chennai station pairs are less than 1 km apart.">
          <div className="grid gap-4 sm:grid-cols-2">
            {([['Nearest used station', cal.byDistanceKm], ['Freshest observation used', cal.byAgeMin]] as const).map(([title, bins]) => (
              <table key={title} className="w-full text-left text-xs"><thead className="muted"><tr><th className="py-1">{title}</th><th>n</th><th>MAE</th><th>Coverage</th></tr></thead>
                <tbody>{Object.entries(bins as Record<string, any>).map(([k, m]) => <tr key={k} className="border-t border-white/5"><td className="py-1">{k}</td><td>{m.n}</td><td>{f1(m.mae)}</td><td>{pct(m.coverage)}</td></tr>)}</tbody></table>
            ))}
          </div>
        </Section>
      )}

      <Section title="Dataset provenance and limitations">
        <p className="muted text-xs">Source: {data.dataset.source} · retrieved {data.generatedAtUtc.slice(0, 16).replace('T', ' ')} UTC · {data.dataset.apiRequests} API requests, {data.dataset.apiRetries} retries, {data.dataset.apiFailures.length} failed, {data.dataset.failedChunks} failed chunks.</p>
        <div className="mt-2 overflow-x-auto"><table className="w-full min-w-[520px] text-left text-xs"><thead className="muted"><tr><th className="py-1">Station</th><th>OpenAQ location</th><th>Sensor</th><th>Class (OpenAQ metadata)</th><th>Hourly records</th></tr></thead>
          <tbody>{data.dataset.sensors.map((x: any) => <tr key={x.key} className="border-t border-white/5"><td className="py-1">{x.name}</td><td>{x.locationId}</td><td>{x.sensorId}</td><td>{x.instrumentClass}</td><td>{x.downloaded}</td></tr>)}</tbody></table></div>
        <ul className="muted mt-3 list-disc space-y-1 pl-5 text-xs">{data.caveats.map((c: string) => <li key={c}>{c}</li>)}</ul>
      </Section>
    </div>
  );
}
