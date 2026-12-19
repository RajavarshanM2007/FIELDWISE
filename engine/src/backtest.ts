import type { Config, Observation, Verdict } from './types';
import { evaluate } from './decision';
import { withConfig } from './model';

/**
 * TIME-ALIGNED LEAVE-ONE-STATION-OUT BACKTEST
 *
 * For each hourly time t and each station j that actually reported near t (the "truth", within ±tolMin):
 *   - pretend station j does not exist; its location becomes the "ground"
 *   - evidence = the latest reading at or before t from every OTHER station (causal: no future data)
 *   - run the same engine used in production and compare its estimate to the truth
 * Truth is itself a noisy sensor reading, so errors include the truth sensor's own noise.
 * This measures how well the engine transfers information across space/time. It says nothing about health outcomes.
 */
export interface BacktestRow {
  stationId: string; t: number; truth: number;
  mean: number | null; lo: number | null; hi: number | null; sigma: number | null;
  verdict: Verdict; truthVerdict: 'GO' | 'NO-GO';
  nUsed: number; nearestKm: number | null; freshestAgeMin: number | null;
  /** baseline: value of the nearest non-stale station, what a naive app would show */
  baselineValue: number | null;
}
export interface BacktestOptions { stepMin?: number; tolMin?: number; fromMs?: number; toMs?: number }

interface Series { obs: Observation[]; ms: number[] }
/** index of the last element with ms <= t, or -1 */
function lastIdxAtOrBefore(ms: number[], t: number): number {
  let lo = 0, hi = ms.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (ms[m] <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

export function backtest(history: Observation[], cfg: Config, opts: BacktestOptions = {}): BacktestRow[] {
  const stepMs = (opts.stepMin ?? 60) * 60000, tolMs = (opts.tolMin ?? 30) * 60000;
  const grouped = new Map<string, Observation[]>();
  for (const o of history) { if (!Number.isFinite(Date.parse(o.timestamp))) continue; if (!grouped.has(o.stationId)) grouped.set(o.stationId, []); grouped.get(o.stationId)!.push(o); }
  const byStation = new Map<string, Series>();
  for (const [id, arr] of grouped) {
    const pairs = arr.map((o) => ({ o, t: Date.parse(o.timestamp) })).sort((a, b) => a.t - b.t); // timestamps parsed ONCE
    byStation.set(id, { obs: pairs.map((p) => p.o), ms: pairs.map((p) => p.t) });
  }
  const all = [...byStation.values()].flatMap((s) => s.ms);
  if (!all.length) return [];
  let mn = Infinity, mx = -Infinity;
  for (const t of all) { if (t < mn) mn = t; if (t > mx) mx = t; }
  const from = opts.fromMs ?? mn, to = opts.toMs ?? mx;
  const rows: BacktestRow[] = [];

  for (let t = Math.ceil(from / stepMs) * stepMs; t <= to; t += stepMs) {
    for (const [sid, s] of byStation) {
      // truth: nearest-in-time reading within tolerance (check the neighbours either side of t)
      const i = lastIdxAtOrBefore(s.ms, t);
      let ti = -1, best = Infinity;
      for (const j of [i, i + 1]) if (j >= 0 && j < s.ms.length) { const d = Math.abs(s.ms[j] - t); if (d <= tolMs && d < best) { best = d; ti = j; } }
      if (ti < 0) continue;
      const truthObs = s.obs[ti];
      const evidence: Observation[] = [];
      for (const [oid, os] of byStation) { if (oid === sid) continue; const k = lastIdxAtOrBefore(os.ms, t); if (k >= 0) evidence.push(os.obs[k]); }
      const ground = { id: sid, name: sid, lat: truthObs.lat, lon: truthObs.lon };
      const ev = evaluate(ground, evidence, t, cfg);
      const used = ev.estimate.used;
      const nearest = used.length ? used.reduce((a, b) => (a.distKm <= b.distKm ? a : b)) : null;
      rows.push({
        stationId: sid, t, truth: truthObs.value,
        mean: ev.estimate.mean, lo: ev.estimate.lo, hi: ev.estimate.hi,
        sigma: ev.estimate.variance != null ? Math.sqrt(ev.estimate.variance) : null,
        verdict: ev.decision.verdict, truthVerdict: truthObs.value <= cfg.threshold ? 'GO' : 'NO-GO',
        nUsed: used.length, nearestKm: nearest?.distKm ?? null,
        freshestAgeMin: used.length ? Math.min(...used.map((u) => u.ageMin)) : null,
        baselineValue: nearest?.obs.value ?? null,
      });
    }
  }
  return rows;
}

export interface Metrics { n: number; mae: number | null; rmse: number | null; bias: number | null; coverage: number | null }
export interface Summary {
  rows: number; withEvidence: number; metrics: Metrics;
  /** the "nearest station" baseline's value error on exactly the rows where the engine also produced an estimate */
  baselineMetrics: Metrics;
  decision: {
    abstainRate: number | null; decided: number;
    engineAccuracyOnDecided: number | null; baselineAccuracyOnSameRows: number | null; baselineAccuracyAllRows: number | null;
    wrongGo: number; wrongNoGo: number;
  };
  byDistanceKm: Record<string, Metrics>; byAgeMin: Record<string, Metrics>;
}

function metrics(rows: BacktestRow[]): Metrics {
  const r = rows.filter((x) => x.mean != null);
  if (!r.length) return { n: 0, mae: null, rmse: null, bias: null, coverage: null };
  const err = r.map((x) => (x.mean as number) - x.truth);
  const n = r.length;
  return {
    n, mae: err.reduce((a, e) => a + Math.abs(e), 0) / n, rmse: Math.sqrt(err.reduce((a, e) => a + e * e, 0) / n),
    bias: err.reduce((a, e) => a + e, 0) / n,
    coverage: r.filter((x) => x.truth >= (x.lo as number) && x.truth <= (x.hi as number)).length / n,
  };
}
function baselineMetrics(rows: BacktestRow[]): Metrics {
  const r = rows.filter((x) => x.baselineValue != null);
  if (!r.length) return { n: 0, mae: null, rmse: null, bias: null, coverage: null };
  const err = r.map((x) => (x.baselineValue as number) - x.truth);
  const n = r.length;
  return { n, mae: err.reduce((a, e) => a + Math.abs(e), 0) / n, rmse: Math.sqrt(err.reduce((a, e) => a + e * e, 0) / n), bias: err.reduce((a, e) => a + e, 0) / n, coverage: null };
}
function bin(rows: BacktestRow[], key: (r: BacktestRow) => number | null, edges: number[], unit: string): Record<string, Metrics> {
  const out: Record<string, Metrics> = {};
  for (let i = 0; i < edges.length; i++) {
    const lo = edges[i], hi = edges[i + 1];
    out[hi == null ? `${lo}+${unit}` : `${lo}-${hi}${unit}`] = metrics(rows.filter((r) => { const k = key(r); return k != null && k >= lo && (hi == null || k < hi); }));
  }
  return out;
}

export function summarize(rows: BacktestRow[], cfg: Config): Summary {
  const ev = rows.filter((r) => r.mean != null);
  const decided = ev.filter((r) => r.verdict !== 'ABSTAIN');
  const acc = (xs: BacktestRow[], pred: (r: BacktestRow) => 'GO' | 'NO-GO' | null) => {
    const v = xs.map((r) => ({ p: pred(r), t: r.truthVerdict })).filter((x) => x.p != null);
    return v.length ? v.filter((x) => x.p === x.t).length / v.length : null;
  };
  const base = (r: BacktestRow) => (r.baselineValue == null ? null : r.baselineValue <= cfg.threshold ? ('GO' as const) : ('NO-GO' as const));
  return {
    rows: rows.length, withEvidence: ev.length, metrics: metrics(rows),
    baselineMetrics: baselineMetrics(ev),
    decision: {
      abstainRate: ev.length ? 1 - decided.length / ev.length : null, decided: decided.length,
      engineAccuracyOnDecided: acc(decided, (r) => r.verdict as 'GO' | 'NO-GO'),
      baselineAccuracyOnSameRows: acc(decided, base), baselineAccuracyAllRows: acc(ev, base),
      wrongGo: decided.filter((r) => r.verdict === 'GO' && r.truthVerdict === 'NO-GO').length,
      wrongNoGo: decided.filter((r) => r.verdict === 'NO-GO' && r.truthVerdict === 'GO').length,
    },
    byDistanceKm: bin(ev, (r) => r.nearestKm, [0, 5, 10, 20], 'km'),
    byAgeMin: bin(ev, (r) => r.freshestAgeMin, [0, 60, 180, 360], 'min'),
  };
}

/** Gaussian negative log-likelihood of truth under the engine's own (mean, sigma). Lower = better calibrated + sharper. */
function nll(rows: BacktestRow[]): number {
  const r = rows.filter((x) => x.mean != null && x.sigma != null && x.sigma > 0);
  if (!r.length) return Infinity;
  return r.reduce((a, x) => a + Math.log(x.sigma as number) + 0.5 * (((x.truth - (x.mean as number)) / (x.sigma as number)) ** 2), 0) / r.length;
}

/** Grid-search model parameters on training rows only. */
export function calibrate(history: Observation[], cfg: Config, opts: BacktestOptions = {}): { config: Config; trainNll: number; tried: number } {
  let best = { config: cfg, trainNll: Infinity, tried: 0 };
  for (const spaceRel of [0.01, 0.02, 0.05, 0.1, 0.2])
    for (const timeRel of [0.02, 0.05, 0.08, 0.15, 0.3])
      for (const errScale of [0.5, 1, 1.5, 2])
       for (const heterogeneity of ['additive', 'multiplicative'] as const) {
        const c = withConfig({
          calibrated: true, heterogeneity,
          params: { ...cfg.params, spaceRel, timeRel, relErr: { reference: cfg.params.relErr.reference * errScale, 'low-cost': cfg.params.relErr['low-cost'] * errScale, unknown: cfg.params.relErr.unknown * errScale } },
        }, cfg);
        best.tried++;
        const score = nll(backtest(history, c, opts));
        if (score < best.trainNll) best = { config: c, trainNll: score, tried: best.tried };
      }
  return best;
}

export interface ValidationReport {
  splitIso: string; train: { fromIso: string; toIso: string }; test: { fromIso: string; toIso: string };
  defaultParamsOnTest: Summary; calibratedParamsOnTest: Summary; calibratedParams: Config['params']; calibratedHeterogeneity: Config['heterogeneity']; gridPointsTried: number;
  notes: string[];
}

/** Temporal holdout: calibrate on the first `trainFrac` of time, evaluate on the rest. */
export function validate(history: Observation[], cfg: Config, trainFrac = 0.7, opts: BacktestOptions = {}): ValidationReport | null {
  const ts = history.map((o) => Date.parse(o.timestamp)).filter(Number.isFinite);
  if (ts.length < 20) return null;
  const from = Math.min(...ts), to = Math.max(...ts), split = from + (to - from) * trainFrac;
  const cal = calibrate(history, cfg, { ...opts, fromMs: from, toMs: split });
  const testOpts = { ...opts, fromMs: split, toMs: to };
  const d = summarize(backtest(history, cfg, testOpts), cfg);
  const c = summarize(backtest(history, cal.config, testOpts), cal.config);
  const iso = (x: number) => new Date(x).toISOString();
  return {
    splitIso: iso(split), train: { fromIso: iso(from), toIso: iso(split) }, test: { fromIso: iso(split), toIso: iso(to) },
    defaultParamsOnTest: d, calibratedParamsOnTest: c, calibratedParams: cal.config.params, calibratedHeterogeneity: cal.config.heterogeneity, gridPointsTried: cal.tried,
    notes: [
      'Leave-one-station-out: each station is hidden and predicted from the others using only readings at or before the target time.',
      'Truth is another sensor reading, so errors include that sensor\'s noise.',
      'These metrics describe estimate error against a held-out sensor. They do not establish health or safety outcomes.',
      'Distance bins use the nearest USED station; age bins use the freshest USED observation.',
    ],
  };
}
