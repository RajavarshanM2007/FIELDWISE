import type { Config, Decision, Estimate, Evaluation, Ground, Observation } from './types';
import { estimate } from './model';

/**
 * Three-valued decision rule (threshold T, interval [lo, hi]):
 *   GO       if hi <= T         the whole plausible range is under the line
 *   NO-GO    if lo >= T         the whole plausible range is over the line
 *   ABSTAIN  otherwise, or if there are too few valid observations
 * Abstaining is a first-class result, not an error.
 * This compares an *estimate of PM2.5* with a user-chosen line. It is not a health or safety determination.
 */
export function decide(est: Estimate, cfg: Config): Decision {
  if (est.used.length === 0 || est.mean == null) {
    return { verdict: 'ABSTAIN', reasons: ['no_valid_observations'], margin: null };
  }
  if (est.used.length < cfg.minObservations) {
    return { verdict: 'ABSTAIN', reasons: ['insufficient_coverage'], margin: null };
  }
  const lo = est.lo as number;
  const hi = est.hi as number;
  const T = cfg.threshold;
  if (hi <= T) return { verdict: 'GO', reasons: [], margin: T - hi };
  if (lo >= T) return { verdict: 'NO-GO', reasons: [], margin: lo - T };
  return { verdict: 'ABSTAIN', reasons: ['interval_straddles_threshold'], margin: -Math.min(hi - T, T - lo) };
}

export function evaluate(ground: Ground, observations: Observation[], nowMs: number, cfg: Config): Evaluation {
  const est = estimate(ground, observations, nowMs, cfg);
  return { estimate: est, decision: decide(est, cfg), config: cfg, nowMs };
}
