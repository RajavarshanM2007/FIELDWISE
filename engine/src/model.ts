import type { Config, Estimate, ExcludedObservation, Ground, Observation, UsedObservation } from './types';
import { haversineKm } from './geo';

/**
 * DEFAULTS ARE NOT CALIBRATED. They are plausible starting values; `calibrated:false` is surfaced in the UI.
 * Use calibrate() on real history (scripts/validate.ts) to fit spaceRel/timeRel.
 */
export const DEFAULT_CONFIG: Config = {
  threshold: 60,
  z: 1.96,
  maxAgeMin: 360,
  maxDistanceKm: 25,
  minObservations: 2,
  params: { relErr: { reference: 0.1, 'low-cost': 0.25, unknown: 0.3 }, spaceRel: 0.05, timeRel: 0.08, floor: 2 },
  heterogeneity: 'multiplicative',
  calibrated: false,
  weightBasis: 'common', // 'own' = original estimator, kept as fallback (see docs/DATA_FINDINGS.md)
};

export const withConfig = (patch: Partial<Config>, base: Config = DEFAULT_CONFIG): Config => ({
  ...base, ...patch, params: { ...base.params, ...(patch.params ?? {}) },
});

/**
 * 1-sigma error (µg/m³) of using one observation as an estimate of the ground's concentration.
 * Three independent error sources add in variance:
 *   measurement   (relErr·v)²           sensor class dependent
 *   spatial       (spaceRel·v)²·km      variance grows linearly with distance (variogram-like)
 *   temporal      (timeRel·v)²·hours    variance grows linearly with age (random-walk-like)
 * Relative (multiplicative) scaling because PM2.5 variability scales with level.
 */
export function observationSigma(v: number, sensorClass: Observation['sensorClass'], distKm: number, ageMin: number, cfg: Config): number {
  const p = cfg.params;
  const val = Math.max(v, 1);
  const variance =
    (p.relErr[sensorClass] * val) ** 2 + (p.spaceRel * val) ** 2 * distKm + (p.timeRel * val) ** 2 * (ageMin / 60);
  return Math.sqrt(Math.max(variance, p.floor ** 2));
}

/**
 * Combine observations into one estimate for the ground.
 *
 * 1. Validate & filter (invalid, future, stale, too far, duplicates -> keep newest per station). Every drop is recorded
 *    with its reason — nothing is silently discarded.
 * 2. Inverse-variance weighted mean. When stations disagree more than their individual error budgets explain
 *    (Cochran's Q > k-1) the interval widens instead of hiding the conflict, in one of two ways (cfg.heterogeneity):
 *      multiplicative (default): every variance × φ = Q/(k-1)  (Birge ratio) — relative trust between sources is kept,
 *      additive: DerSimonian–Laird τ² added to every variance — treats all sources as equally unreliable.
 *    Which one transfers better is an empirical question: compare them with the backtest on real data.
 * 3. Interval = mean ± z·sqrt(1/Σw*). This is a *model-based* interval; its real coverage is measured by backtest.
 */
export function estimate(ground: Ground, observations: Observation[], nowMs: number, cfg: Config): Estimate {
  const excluded: ExcludedObservation[] = [];
  const candidates: { obs: Observation; distKm: number; ageMin: number }[] = [];

  for (const obs of observations) {
    const t = Date.parse(obs.timestamp);
    const distKm = haversineKm(ground.lat, ground.lon, obs.lat, obs.lon);
    const ageMin = (nowMs - t) / 60000;
    if (!Number.isFinite(obs.value) || obs.value < 0 || obs.value > 2000 || !Number.isFinite(t) || !Number.isFinite(distKm)) {
      excluded.push({ obs, reason: 'invalid_value', distKm: distKm || 0, ageMin: ageMin || 0 }); continue;
    }
    if (ageMin < -5) { excluded.push({ obs, reason: 'future_timestamp', distKm, ageMin }); continue; }
    if (ageMin > cfg.maxAgeMin) { excluded.push({ obs, reason: 'stale', distKm, ageMin }); continue; }
    if (distKm > cfg.maxDistanceKm) { excluded.push({ obs, reason: 'too_far', distKm, ageMin }); continue; }
    candidates.push({ obs, distKm, ageMin: Math.max(0, ageMin) });
  }

  // one reading per station: newest wins
  const newest = new Map<string, (typeof candidates)[number]>();
  for (const c of candidates) {
    const prev = newest.get(c.obs.stationId);
    if (!prev || c.ageMin < prev.ageMin) {
      if (prev) excluded.push({ ...prev, reason: 'superseded' });
      newest.set(c.obs.stationId, c);
    } else excluded.push({ ...c, reason: 'superseded' });
  }
  const kept = [...newest.values()];
  if (kept.length === 0) return { used: [], excluded, mean: null, variance: null, tau2: 0, inflation: 1, lo: null, hi: null };

  let scale: number | null = null;
  if (cfg.weightBasis === 'common') { const vs = kept.map((c) => c.obs.value).sort((a, b) => a - b); const h = vs.length >> 1; scale = vs.length % 2 ? vs[h] : (vs[h - 1] + vs[h]) / 2; }
  const sig = kept.map((c) => observationSigma(scale ?? c.obs.value, c.obs.sensorClass, c.distKm, c.ageMin, cfg));
  const w = sig.map((s) => 1 / (s * s));
  const sw = w.reduce((a, b) => a + b, 0);
  const muFixed = kept.reduce((a, c, i) => a + w[i] * c.obs.value, 0) / sw;
  const k = kept.length;
  let tau2 = 0, inflation = 1;
  if (k > 1) {
    const Q = kept.reduce((a, c, i) => a + w[i] * (c.obs.value - muFixed) ** 2, 0);
    if (cfg.heterogeneity === 'additive') {
      const C = sw - w.reduce((a, x) => a + x * x, 0) / sw;
      tau2 = C > 0 ? Math.max(0, (Q - (k - 1)) / C) : 0;
    } else {
      inflation = Math.max(1, Q / (k - 1)); // Birge ratio: every source's variance scaled by the same factor
    }
  }
  const ws = sig.map((s) => 1 / (inflation * s * s + tau2));
  const sws = ws.reduce((a, b) => a + b, 0);
  const mean = kept.reduce((a, c, i) => a + ws[i] * c.obs.value, 0) / sws;
  const variance = 1 / sws;
  const half = cfg.z * Math.sqrt(variance);

  const used: UsedObservation[] = kept
    .map((c, i) => ({
      obs: c.obs, distKm: c.distKm, ageMin: c.ageMin, sigma: sig[i], weight: ws[i] / sws,
      overdue: c.obs.cadenceMin != null && c.ageMin > 2 * c.obs.cadenceMin,
    }))
    .sort((a, b) => b.weight - a.weight);

  return { used, excluded, mean, variance, tau2, inflation, lo: Math.max(0, mean - half), hi: mean + half };
}

/** Median gap (minutes) between consecutive timestamps; undefined if fewer than 3 points. */
export function estimateCadenceMin(timestamps: string[]): number | undefined {
  const t = timestamps.map((s) => Date.parse(s)).filter(Number.isFinite).sort((a, b) => a - b);
  if (t.length < 3) return undefined;
  const gaps = t.slice(1).map((x, i) => (x - t[i]) / 60000).filter((g) => g > 0).sort((a, b) => a - b);
  if (!gaps.length) return undefined;
  const m = Math.floor(gaps.length / 2);
  return gaps.length % 2 ? gaps[m] : (gaps[m - 1] + gaps[m]) / 2;
}
