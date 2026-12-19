import type { Config, Ground, Observation, SensorClass, Verdict } from './types';
import { evaluate } from './decision';
import { haversineKm } from './geo';

/**
 * VALUE OF INFORMATION — "which one extra measurement would most likely settle the decision?"
 *
 * Preposterior analysis under the engine's OWN model: for each candidate new measurement we
 *   1. predict what it would read: r ~ Normal(current mean, current variance + that measurement's own error²)
 *   2. for a grid of r values, add it to the evidence, recompute the full estimate (τ² included) and the verdict
 *   3. weight the verdicts by the predictive density of r.
 * The result is a distribution over {GO, NO-GO, ABSTAIN} *within the model*. It is a ranking device for choosing
 * what to check next. It is NOT a probability that conditions are safe, and it is only as good as the model params
 * (see `config.calibrated`).
 *
 * Candidates: (a) a fresh report from each existing station that is stale/overdue/used; (b) a hand-held reference
 * monitor at the ground; (c) a hand-held low-cost monitor at the ground. We make no claim about when a station will
 * next report: we only show cadence if it was measured from history.
 */
export interface VoiCandidate {
  id: string;
  kind: 'station_refresh' | 'on_ground_reference' | 'on_ground_lowcost';
  label: string;
  stationId?: string;
  /** model-relative distribution of the verdict after the new measurement */
  outcome: Record<Verdict, number>;
  /** probability (within the model) that the decision is no longer ABSTAIN */
  resolves: number;
  /** expected 1-sigma of the combined estimate afterwards */
  expectedSigmaAfter: number | null;
  observedCadenceMin?: number;
}

const GRID = 41;
const npdf = (z: number) => Math.exp(-0.5 * z * z);

export function valueOfInformation(ground: Ground, obs: Observation[], nowMs: number, cfg: Config): VoiCandidate[] {
  const base = evaluate(ground, obs, nowMs, cfg);
  if (base.estimate.mean == null) return [];
  const mu = base.estimate.mean;
  const baseVar = base.estimate.variance as number;
  const p = cfg.params;

  type Cand = { id: string; kind: VoiCandidate['kind']; label: string; stationId?: string; lat: number; lon: number; cls: SensorClass; name?: string; cadence?: number };
  const cands: Cand[] = [];
  const seen = new Set<string>();
  const stationInfo = [...base.estimate.used.map((u) => u.obs), ...base.estimate.excluded.filter((e) => e.reason === 'stale').map((e) => e.obs)];
  for (const o of stationInfo) {
    if (seen.has(o.stationId)) continue;
    seen.add(o.stationId);
    const d = haversineKm(ground.lat, ground.lon, o.lat, o.lon);
    if (d > cfg.maxDistanceKm) continue;
    cands.push({ id: `refresh:${o.stationId}`, kind: 'station_refresh', label: `Fresh report from ${o.name ?? o.stationId}`, stationId: o.stationId, lat: o.lat, lon: o.lon, cls: o.sensorClass, name: o.name, cadence: o.cadenceMin });
  }
  cands.push({ id: 'ground:reference', kind: 'on_ground_reference', label: 'Reference-grade reading at the ground', lat: ground.lat, lon: ground.lon, cls: 'reference' });
  cands.push({ id: 'ground:lowcost', kind: 'on_ground_lowcost', label: 'Low-cost sensor reading at the ground', lat: ground.lat, lon: ground.lon, cls: 'low-cost' });

  const out: VoiCandidate[] = [];
  for (const c of cands) {
    const dist = haversineKm(ground.lat, ground.lon, c.lat, c.lon);
    const sigmaNew = Math.sqrt(Math.max((p.relErr[c.cls] * Math.max(mu, 1)) ** 2 + (p.spaceRel * Math.max(mu, 1)) ** 2 * dist, p.floor ** 2));
    const sd = Math.sqrt(baseVar + sigmaNew ** 2);
    const outcome: Record<Verdict, number> = { GO: 0, 'NO-GO': 0, ABSTAIN: 0 };
    let wsum = 0, sigmaAcc = 0, sigmaW = 0;
    const withoutOld = c.stationId ? obs.filter((o) => o.stationId !== c.stationId) : obs;
    for (let i = 0; i < GRID; i++) {
      const z = -3.5 + (7 * i) / (GRID - 1);
      const r = Math.max(0, mu + z * sd);
      const w = npdf(z);
      const synthetic: Observation = {
        stationId: c.stationId ?? c.id, name: c.name, lat: c.lat, lon: c.lon, value: r,
        timestamp: new Date(nowMs).toISOString(), sensorClass: c.cls, provenance: 'simulated', source: 'voi:hypothetical', modified: true,
      };
      const e = evaluate(ground, [...withoutOld, synthetic], nowMs, cfg);
      outcome[e.decision.verdict] += w;
      wsum += w;
      if (e.estimate.variance != null) { sigmaAcc += w * Math.sqrt(e.estimate.variance); sigmaW += w; }
    }
    (Object.keys(outcome) as Verdict[]).forEach((k) => (outcome[k] /= wsum));
    out.push({
      id: c.id, kind: c.kind, label: c.label, stationId: c.stationId, outcome,
      resolves: 1 - outcome.ABSTAIN, expectedSigmaAfter: sigmaW ? sigmaAcc / sigmaW : null, observedCadenceMin: c.cadence,
    });
  }
  // most useful first: highest chance the decision becomes decidable; ties -> smaller expected sigma
  out.sort((a, b) => b.resolves - a.resolves || (a.expectedSigmaAfter ?? 1e9) - (b.expectedSigmaAfter ?? 1e9));
  return out;
}
