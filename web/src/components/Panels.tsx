import { useEffect, useState } from 'react';
import { bearingDeg } from '@fieldwise/engine';
import type { Config, Estimate, FlipReport, Ground, Verdict, VoiCandidate } from '@fieldwise/engine';
import { fmt, fmtDur } from '../lib/explain';
import { VERDICT_STYLE, VerdictChip, label } from './ui';

const nameOf = (id: string, est: Estimate) => {
  const o = est.used.find((u) => u.obs.stationId === id)?.obs;
  return o ? label(o) : id;
};

/** Flip analysis summary: the smallest changes that reverse the call. */
export function FlipPanel({ flip, est, nowMs, cfg }: { flip: FlipReport; est: Estimate; nowMs: number; cfg: Config }) {
  if (!est.used.length) return <p className="muted text-sm">Nothing to analyse: there is no usable evidence, so there is no decision to flip. Fragility only exists once there are readings.</p>;
  const s = flip.smallestOverall;
  return (
    <div className="space-y-4">
      {s ? (
        <div className="panel2 p-3">
          <div className="muted text-xs">Smallest change found that reverses this call</div>
          <div className="mt-1 text-lg font-semibold">{fmt(s.l2, 1)} µg/m³ <span className="muted text-sm font-normal">(L2 size, {s.family === 'mean_shift_only' ? 'coordinated shift of all readings, weight-aligned' : s.family === 'uniform_shift' ? 'same shift on every reading' : 'one reading'})</span> → <VerdictChip v={s.newVerdict} small /></div>
          <p className="muted mt-1 text-xs">An upper bound on the true minimum: we search several explicit perturbation families, not every possible change.</p>
        </div>
      ) : <p className="muted text-sm">No flip found within ±400 µg/m³ — the decision is extremely robust to reading changes.</p>}

      <div>
        <div className="mb-1 text-xs font-medium">One reading changes</div>
        <ul className="space-y-1 text-sm">
          {flip.singleReading.map((f) => (
            <li key={f.stationId} className="flex items-center justify-between gap-2">
              <span>{nameOf(f.stationId, est)} <span className="muted">{f.direction === 'up' ? '▲ +' : '▼ −'}{fmt(f.delta, 1)} ({fmt(f.fromValue)}→{fmt(f.toValue)})</span></span>
              <VerdictChip v={f.newVerdict} small />
            </li>
          ))}
          {flip.singleReading.length === 0 && <li className="muted text-xs">No single reading can flip it alone.</li>}
        </ul>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <div className="mb-1 text-xs font-medium">All readings shift together</div>
          <div className="muted text-xs">
            {flip.uniformShift.up != null ? <>▲ +{fmt(flip.uniformShift.up, 1)} → {flip.uniformShift.newVerdictUp}</> : '▲ no flip in range'}<br />
            {flip.uniformShift.down != null ? <>▼ −{fmt(flip.uniformShift.down, 1)} → {flip.uniformShift.newVerdictDown}</> : '▼ no flip in range'}
          </div>
        </div>
        <div>
          <div className="mb-1 text-xs font-medium">If a sensor fails</div>
          <ul className="space-y-0.5 text-xs">
            {flip.removal.map((r) => (
              <li key={r.stationId} className="flex items-center justify-between gap-2">
                <span className="muted truncate">{nameOf(r.stationId, est)}</span>
                {r.pivotal ? <VerdictChip v={r.verdictWithout} small /> : <span className="muted">no change</span>}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {flip.shelfLife && (
        <div className="panel2 p-3 text-sm">
          <div className="muted text-xs">Decision shelf life</div>
          With <b>no new reports</b>, this {flip.baseVerdict} holds for about <b>{fmtDur(flip.shelfLife.minutes)}</b> (until ~{new Date(nowMs + flip.shelfLife.minutes * 60000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}), then becomes {flip.shelfLife.newVerdict}
          {flip.shelfLife.becauseAllStale ? ' because every reading passes the age limit' : ' as the evidence ages and its uncertainty grows'}.
          <div className="muted mt-1 text-xs">Derived from the model's age-error growth, not a recommended recheck interval. Compare with each station's observed reporting gap above.</div>
          {est.used.some((u) => u.overdue) && <div className="mt-1 text-xs" style={{ color: 'var(--abstain)' }}>Some stations are already overdue relative to their usual gap.</div>}
        </div>
      )}
      <div className="muted text-[11px]">Influence (weight): {flip.influence.map((i) => `${nameOf(i.stationId, est)} ${(i.weight * 100).toFixed(0)}%${i.pivotal ? ' (pivotal)' : ''}`).join(' · ')}</div>
      <span hidden>{cfg.threshold}</span>
    </div>
  );
}

const SEG: [Verdict, string][] = [['GO', 'var(--go)'], ['ABSTAIN', 'var(--abstain)'], ['NO-GO', 'var(--nogo)']];

/** Value of information: which one extra measurement would most likely make the decision decidable. */
export function VoiPanel({ voi, baseVerdict }: { voi: VoiCandidate[]; baseVerdict: Verdict }) {
  if (!voi.length) return <p className="muted text-sm">No evidence to extend — any measurement near the ground would help.</p>;
  return (
    <div className="space-y-3">
      <p className="muted text-xs">
        {baseVerdict === 'ABSTAIN' ? 'Which single new measurement would most likely let us make a call?' : 'Which single new measurement would most likely keep this call standing?'} Computed by simulating the new reading across the range the model predicts for it.
        <b> Model-relative — not a probability that conditions are safe.</b>
      </p>
      <ol className="space-y-2">
        {voi.slice(0, 5).map((c, i) => (
          <li key={c.id} className={`panel2 p-3 ${i === 0 ? 'ring-1' : ''}`} style={i === 0 ? { borderColor: 'var(--accent)' } : undefined}>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="font-medium">{i === 0 && <span className="chip mr-2" style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }}>most valuable</span>}{c.label}</span>
              <span className="muted text-xs tabular-nums">decidable {(c.resolves * 100).toFixed(0)}%</span>
            </div>
            <div className="mt-2 flex h-2 overflow-hidden rounded" role="img" aria-label={`GO ${(c.outcome.GO * 100).toFixed(0)}%, abstain ${(c.outcome.ABSTAIN * 100).toFixed(0)}%, no-go ${(c.outcome['NO-GO'] * 100).toFixed(0)}%`}>
              {SEG.map(([k, col]) => <div key={k} style={{ width: `${c.outcome[k] * 100}%`, background: col }} title={`${k} ${(c.outcome[k] * 100).toFixed(0)}%`} />)}
            </div>
            <div className="muted mt-1 flex justify-between text-[11px]">
              <span>after: {SEG.map(([k]) => `${k} ${(c.outcome[k] * 100).toFixed(0)}%`).join(' · ')}</span>
              <span>{c.expectedSigmaAfter != null ? `expected σ ≈ ${c.expectedSigmaAfter.toFixed(1)}` : ''}{c.kind === 'station_refresh' ? (c.observedCadenceMin != null ? ` · station usually reports every ${fmt(c.observedCadenceMin)} min` : ' · reporting cadence unknown') : ''}</span>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Top-down schematic: ground at centre, stations by true bearing and distance, size = weight, ring = distance. */
export function StationMap({ ground, est, cfg }: { ground: Ground; est: Estimate; cfg: Config }) {
  const S = 260, c = S / 2, R = c - 18;
  const farthest = Math.max(1, ...est.used.map((u) => u.distKm), ...est.excluded.map((x) => Math.min(x.distKm, cfg.maxDistanceKm * 1.5)));
  const maxKm = Math.min(cfg.maxDistanceKm * 1.5, Math.ceil(farthest * 1.15));
  const pt = (km: number, b: number) => ({ x: c + (Math.min(km, maxKm) / maxKm) * R * Math.sin((b * Math.PI) / 180), y: c - (Math.min(km, maxKm) / maxKm) * R * Math.cos((b * Math.PI) / 180) });
  return (
    <svg viewBox={`0 0 ${S} ${S}`} className="mx-auto w-full max-w-[280px]" role="img" aria-label="Schematic map of stations around the ground">
      {[0.25, 0.5, 1].map((f) => Math.max(1, Math.round((maxKm * f) / (maxKm > 8 ? 1 : 0.5)) * (maxKm > 8 ? 1 : 0.5))).filter((k, i, arr) => k <= maxKm && arr.indexOf(k) === i).map((k) => (
        <g key={k}><circle cx={c} cy={c} r={(k / maxKm) * R} fill="none" stroke="var(--line)" strokeDasharray="3 4" /><text x={c + 4} y={c - (k / maxKm) * R - 2} fontSize={9} fill="var(--muted)">{k} km</text></g>
      ))}
      <text x={c} y={11} textAnchor="middle" fontSize={10} fill="var(--muted)">N</text>
      {[...est.used.map((u) => ({ o: u.obs, km: u.distKm, w: u.weight, used: true, age: u.ageMin })), ...est.excluded.map((x) => ({ o: x.obs, km: x.distKm, w: 0, used: false, age: x.ageMin }))].map((s, i) => {
        const p = pt(s.km, bearingDeg(ground.lat, ground.lon, s.o.lat, s.o.lon));
        return (
          <g key={i} opacity={s.used ? 1 : 0.4}>
            <circle cx={p.x} cy={p.y} r={5 + s.w * 14} fill={s.age > 180 ? 'var(--abstain)' : 'var(--accent)'} opacity={0.85}><title>{label(s.o)} · {s.km.toFixed(1)} km · {fmt(s.o.value)} µg/m³</title></circle>
            <text x={p.x} y={p.y - 9 - s.w * 14} textAnchor="middle" fontSize={9} fill="var(--text)">{fmt(s.o.value)}</text>
          </g>
        );
      })}
      <circle cx={c} cy={c} r={6} fill="var(--text)" /><text x={c} y={c + 18} textAnchor="middle" fontSize={10} fill="var(--text)">ground</text>
    </svg>
  );
}

/** Real validation results only. If none exist the panel says so; it never invents numbers. */
export function ValidationPanel() {
  const [v, setV] = useState<any | null | undefined>(undefined);
  useEffect(() => { fetch('/validation.json').then((r) => (r.ok && r.headers.get('content-type')?.includes('json') ? r.json() : null)).then(setV).catch(() => setV(null)); }, []);
  if (v === undefined) return <p className="muted text-sm">Loading…</p>;
  if (!v) return (
    <div className="text-sm">
      <p><b>No real-data validation has been run yet.</b></p>
      <p className="muted mt-1">Nothing is shown here until it has been. Run <code>npm run spike</code> (needs a free OpenAQ key) then <code>npm run validate</code> to produce a time-aligned, leave-one-station-out, temporal-holdout report from real historical readings. The simulated scenarios in this demo are stress tests, not evidence of accuracy.</p>
    </div>
  );
  const s = v.calibratedParamsOnTest, d = v.defaultParamsOnTest;
  const pct = (x: number | null) => (x == null ? '—' : `${(x * 100).toFixed(0)}%`);
  const row = (k: string, m: any) => (
    <tr key={k} className="border-t border-white/5"><td className="py-1">{k}</td><td>{m.n}</td><td>{fmt(m.mae, 1)}</td><td>{fmt(m.rmse, 1)}</td><td>{fmt(m.bias, 1)}</td><td>{pct(m.coverage)}</td></tr>
  );
  return (
    <div className="space-y-3 text-sm">
      <p className="muted text-xs">{v.observations} real readings · {v.stations} stations · holdout {new Date(v.test.fromIso).toLocaleDateString()} → {new Date(v.test.toIso).toLocaleDateString()} · {v.provenance}</p>
      <table className="w-full text-left text-xs"><thead className="muted"><tr><th>Group</th><th>n</th><th>MAE</th><th>RMSE</th><th>bias</th><th>95% cover</th></tr></thead>
        <tbody>{row('All (calibrated)', s.metrics)}{row('All (default params)', d.metrics)}
          {Object.entries(s.byDistanceKm).map(([k, m]) => row(`distance ${k}`, m))}
          {Object.entries(s.byAgeMin).map(([k, m]) => row(`age ${k}`, m))}</tbody></table>
      <p className="text-xs">Abstained on {pct(s.decision.abstainRate)} of cases. When it decided, it agreed with the held-out sensor {pct(s.decision.engineAccuracyOnDecided)} of the time vs {pct(s.decision.baselineAccuracyOnSameRows)} for "nearest station" on the same cases.</p>
      <p className="muted text-[11px]">{(v.notes as string[]).join(' ')}</p>
    </div>
  );
}

export { VERDICT_STYLE };
