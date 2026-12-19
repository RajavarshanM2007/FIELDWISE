import type { Config, Ground, Observation, Verdict } from './types';
import { evaluate } from './decision';

/**
 * FLIP ANALYSIS — "what is the smallest change in the evidence that reverses the decision?"
 *
 * The decision is a deterministic function D(evidence). We search several explicit perturbation families and report
 * the smallest flip found in each. We do NOT claim a single global minimum over all possible perturbations: that
 * search space is unbounded. What we do guarantee:
 *   - single-reading flips: smallest |δ| on ONE station's reading (L0 = 1), found by dense scan + bisection
 *   - uniform shift:        smallest δ added to ALL readings together (L∞ minimum for a common shift)
 *   - mean-shift only:      the mean is linear in readings (mean = Σ ωᵢ vᵢ), so moving readings along ω is the
 *                           minimum-L2-norm way to move the MEAN by t (L2 size t/‖ω‖). It deliberately avoids creating
 *                           disagreement, so it is often LARGER than a single-reading flip, which can flip the verdict by
 *                           inflating τ² (a lone outlier makes the engine abstain). Both are reported.
 *   - smallestOverall:      the smallest L2-size flip across all families above — an upper bound on the true minimum.
 *   - removal:              does dropping one station change the verdict? (sensor failure)
 *   - shelf life:           how long can every observation age with NO new reports before the verdict changes?
 */

export interface ValueFlip { stationId: string; direction: 'up' | 'down'; delta: number; fromValue: number; toValue: number; newVerdict: Verdict }
export interface RemovalResult { stationId: string; verdictWithout: Verdict; pivotal: boolean }
export interface Influence { stationId: string; weight: number; leaveOneOutShift: number | null; pivotal: boolean }
export interface ShelfLife { minutes: number; newVerdict: Verdict; becauseAllStale: boolean }
export interface FlipReport {
  baseVerdict: Verdict;
  singleReading: ValueFlip[]; // one entry per station (smallest of up/down), sorted by |delta|
  smallestSingle: ValueFlip | null;
  uniformShift: { up: number | null; down: number | null; newVerdictUp: Verdict | null; newVerdictDown: Verdict | null };
  smallestOverall: { family: 'single_reading' | 'uniform_shift' | 'mean_shift_only'; l2: number; newVerdict: Verdict } | null;
  jointL2: { meanShift: number; l2Norm: number; direction: 'up' | 'down'; newVerdict: Verdict } | null;
  removal: RemovalResult[];
  influence: Influence[];
  shelfLife: ShelfLife | null;
}

type Obs = Observation[];
const verdictOf = (g: Ground, o: Obs, now: number, c: Config) => evaluate(g, o, now, c).decision.verdict;

const shiftOne = (o: Obs, id: string, d: number): Obs =>
  o.map((x) => (x.stationId === id ? { ...x, value: Math.max(0, x.value + d), modified: true } : x));
const shiftAll = (o: Obs, d: number, ids: Set<string>): Obs =>
  o.map((x) => (ids.has(x.stationId) ? { ...x, value: Math.max(0, x.value + d), modified: true } : x));

/** Smallest d in (0, maxD] where f(d) != base. Dense scan, then bisection to `tol`. */
function firstChange(base: Verdict, f: (d: number) => Verdict, maxD: number, tol = 0.01, steps = 400): { d: number; v: Verdict } | null {
  if (maxD <= 0) return null;
  let prev = 0;
  for (let i = 1; i <= steps; i++) {
    const d = (maxD * i) / steps;
    if (f(d) !== base) {
      let lo = prev, hi = d;
      while (hi - lo > tol) { const mid = (lo + hi) / 2; if (f(mid) !== base) hi = mid; else lo = mid; }
      return { d: hi, v: f(hi) };
    }
    prev = d;
  }
  return null;
}

/** Up/down flips of ONE station's reading with all else held fixed, smallest first (0, 1 or 2 entries). */
export function singleFlipsFor(ground: Ground, obs: Obs, stationId: string, nowMs: number, cfg: Config): ValueFlip[] {
  const base = verdictOf(ground, obs, nowMs, cfg);
  const cur = obs.find((o) => o.stationId === stationId);
  if (!cur) return [];
  const v = cur.value;
  const up = firstChange(base, (d) => verdictOf(ground, shiftOne(obs, stationId, d), nowMs, cfg), 400);
  const dn = firstChange(base, (d) => verdictOf(ground, shiftOne(obs, stationId, -d), nowMs, cfg), v);
  const out: ValueFlip[] = [];
  if (up) out.push({ stationId, direction: 'up', delta: up.d, fromValue: v, toValue: v + up.d, newVerdict: up.v });
  if (dn) out.push({ stationId, direction: 'down', delta: dn.d, fromValue: v, toValue: v - dn.d, newVerdict: dn.v });
  return out.sort((a, b) => a.delta - b.delta);
}

export function flipAnalysis(ground: Ground, obs: Obs, nowMs: number, cfg: Config): FlipReport {
  const base = evaluate(ground, obs, nowMs, cfg);
  const baseVerdict = base.decision.verdict;
  const used = base.estimate.used;
  const MAXUP = 400;

  // single-reading flips
  const singles: ValueFlip[] = [];
  for (const u of used) {
    const best = singleFlipsFor(ground, obs, u.obs.stationId, nowMs, cfg)[0];
    if (best) singles.push(best);
  }
  singles.sort((a, b) => a.delta - b.delta);

  // uniform shift on every used station
  const ids = new Set(used.map((u) => u.obs.stationId));
  const upU = firstChange(baseVerdict, (d) => verdictOf(ground, shiftAll(obs, d, ids), nowMs, cfg), MAXUP);
  const maxV = Math.max(0, ...used.map((u) => u.obs.value));
  const dnU = firstChange(baseVerdict, (d) => verdictOf(ground, shiftAll(obs, -d, ids), nowMs, cfg), maxV);

  // joint weight-aligned (minimum-L2 for the mean)
  let jointL2: FlipReport['jointL2'] = null;
  if (used.length > 0) {
    const omega = new Map(used.map((u) => [u.obs.stationId, u.weight]));
    const norm2 = Math.sqrt([...omega.values()].reduce((a, w) => a + w * w, 0));
    const applyT = (t: number): Obs => {
      const denom = [...omega.values()].reduce((a, w) => a + w * w, 0);
      return obs.map((x) => (omega.has(x.stationId) ? { ...x, value: Math.max(0, x.value + (t * (omega.get(x.stationId) as number)) / denom), modified: true } : x));
    };
    const up = firstChange(baseVerdict, (t) => verdictOf(ground, applyT(t), nowMs, cfg), MAXUP);
    const dn = firstChange(baseVerdict, (t) => verdictOf(ground, applyT(-t), nowMs, cfg), maxV);
    const pick = [up && { t: up.d, dir: 'up' as const, v: up.v }, dn && { t: dn.d, dir: 'down' as const, v: dn.v }].filter(Boolean) as { t: number; dir: 'up' | 'down'; v: Verdict }[];
    pick.sort((a, b) => a.t - b.t);
    if (pick[0]) jointL2 = { meanShift: pick[0].t, l2Norm: pick[0].t / norm2, direction: pick[0].dir, newVerdict: pick[0].v };
  }

  // removal / influence
  const removal: RemovalResult[] = [];
  const influence: Influence[] = [];
  for (const u of used) {
    const without = obs.filter((x) => x.stationId !== u.obs.stationId);
    const e = evaluate(ground, without, nowMs, cfg);
    const pivotal = e.decision.verdict !== baseVerdict;
    removal.push({ stationId: u.obs.stationId, verdictWithout: e.decision.verdict, pivotal });
    influence.push({
      stationId: u.obs.stationId, weight: u.weight, pivotal,
      leaveOneOutShift: e.estimate.mean != null && base.estimate.mean != null ? e.estimate.mean - base.estimate.mean : null,
    });
  }
  influence.sort((a, b) => b.weight - a.weight);

  // shelf life: age every observation, no new reports
  let shelfLife: ShelfLife | null = null;
  if (baseVerdict !== 'ABSTAIN' && used.length) {
    const aged = (m: number): Obs => obs.map((x) => ({ ...x, timestamp: new Date(Date.parse(x.timestamp) - m * 60000).toISOString() }));
    const r = firstChange(baseVerdict, (m) => verdictOf(ground, aged(m), nowMs, cfg), cfg.maxAgeMin + 1, 0.5, 720);
    if (r) {
      const e = evaluate(ground, aged(r.d), nowMs, cfg);
      shelfLife = { minutes: r.d, newVerdict: r.v, becauseAllStale: e.estimate.used.length === 0 };
    }
  }

  const fam: NonNullable<FlipReport['smallestOverall']>[] = [];
  if (singles[0]) fam.push({ family: 'single_reading', l2: singles[0].delta, newVerdict: singles[0].newVerdict });
  const k = used.length;
  if (upU) fam.push({ family: 'uniform_shift', l2: upU.d * Math.sqrt(k), newVerdict: upU.v });
  if (dnU) fam.push({ family: 'uniform_shift', l2: dnU.d * Math.sqrt(k), newVerdict: dnU.v });
  if (jointL2) fam.push({ family: 'mean_shift_only', l2: jointL2.l2Norm, newVerdict: jointL2.newVerdict });
  fam.sort((a, b) => a.l2 - b.l2);

  return {
    baseVerdict, smallestOverall: fam[0] ?? null, singleReading: singles, smallestSingle: singles[0] ?? null,
    uniformShift: { up: upU?.d ?? null, down: dnU?.d ?? null, newVerdictUp: upU?.v ?? null, newVerdictDown: dnU?.v ?? null },
    jointL2, removal, influence, shelfLife,
  };
}
