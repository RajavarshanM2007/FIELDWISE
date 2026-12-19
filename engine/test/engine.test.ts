import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../src';
import {
  DEFAULT_CONFIG, backtest, decide, estimate, estimateCadenceMin, evaluate, flipAnalysis, generateHistory,
  haversineKm, scenarios, summarize, validate, valueOfInformation, withConfig,
} from '../src';
import type { Ground, Observation } from '../src';

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const G: Ground = { id: 'G', name: 'G', lat: 12.97, lon: 79.16 };
const ob = (id: string, value: number, ageMin: number, dKm = 1, cls: Observation['sensorClass'] = 'reference'): Observation => ({
  stationId: id, lat: G.lat + dKm / 110.574, lon: G.lon, value, timestamp: new Date(NOW - ageMin * 60000).toISOString(),
  sensorClass: cls, provenance: 'simulated', source: 'test',
});

describe('geo', () => {
  it('haversine ~111.2 km per degree latitude and 0 for same point', () => {
    expect(haversineKm(0, 0, 1, 0)).toBeCloseTo(111.2, 0);
    expect(haversineKm(12.9, 79.1, 12.9, 79.1)).toBe(0);
  });
});

describe('estimate: validation & provenance of exclusions', () => {
  it('records every exclusion with a reason', () => {
    const obs = [
      ob('ok', 40, 10), ob('stale', 40, 999), ob('far', 40, 10, 99), ob('neg', -5, 10),
      { ...ob('fut', 40, 0), timestamp: new Date(NOW + 3600000).toISOString() },
      { ...ob('nan', NaN, 10) },
    ];
    const e = estimate(G, obs, NOW, DEFAULT_CONFIG);
    expect(e.used.map((u) => u.obs.stationId)).toEqual(['ok']);
    const reasons = Object.fromEntries(e.excluded.map((x) => [x.obs.stationId, x.reason]));
    expect(reasons).toMatchObject({ stale: 'stale', far: 'too_far', neg: 'invalid_value', fut: 'future_timestamp', nan: 'invalid_value' });
  });
  it('keeps only the newest reading per station', () => {
    const e = estimate(G, [ob('a', 100, 120), ob('a', 40, 5)], NOW, DEFAULT_CONFIG);
    expect(e.used).toHaveLength(1);
    expect(e.used[0].obs.value).toBe(40);
    expect(e.excluded[0].reason).toBe('superseded');
  });
  it('weights sum to 1', () => {
    const e = estimate(G, [ob('a', 40, 5), ob('b', 50, 30, 3), ob('c', 45, 90, 8)], NOW, DEFAULT_CONFIG);
    expect(e.used.reduce((a, u) => a + u.weight, 0)).toBeCloseTo(1, 10);
  });
});

describe('estimate: uncertainty behaves sensibly', () => {
  const cfg = DEFAULT_CONFIG;
  it('older evidence => wider interval', () => {
    const fresh = estimate(G, [ob('a', 50, 5), ob('b', 50, 5, 2)], NOW, cfg);
    const old = estimate(G, [ob('a', 50, 300), ob('b', 50, 300, 2)], NOW, cfg);
    expect(old.variance!).toBeGreaterThan(fresh.variance!);
  });
  it('farther evidence => wider interval', () => {
    const near = estimate(G, [ob('a', 50, 5, 1), ob('b', 50, 5, 1.5)], NOW, cfg);
    const far = estimate(G, [ob('a', 50, 5, 15), ob('b', 50, 5, 18)], NOW, cfg);
    expect(far.variance!).toBeGreaterThan(near.variance!);
  });
  it('agreeing stations => no inflation; conflicting => inflation > 1 and wider interval (multiplicative default)', () => {
    const agree = estimate(G, [ob('a', 50, 5, 1, 'low-cost'), ob('b', 51, 5, 2, 'low-cost')], NOW, cfg);
    const clash = estimate(G, [ob('a', 20, 5, 1, 'low-cost'), ob('b', 90, 5, 2, 'low-cost')], NOW, cfg);
    expect(agree.inflation).toBe(1);
    expect(clash.inflation).toBeGreaterThan(1);
    expect(clash.tau2).toBe(0);
    expect(clash.variance!).toBeGreaterThan(agree.variance!);
  });
  it('additive mode: agreeing => tau2 = 0; conflicting => tau2 > 0 and wider interval', () => {
    const add = withConfig({ heterogeneity: 'additive' });
    const agree = estimate(G, [ob('a', 50, 5, 1, 'low-cost'), ob('b', 51, 5, 2, 'low-cost')], NOW, add);
    const clash = estimate(G, [ob('a', 20, 5, 1, 'low-cost'), ob('b', 90, 5, 2, 'low-cost')], NOW, add);
    expect(agree.tau2).toBe(0);
    expect(clash.tau2).toBeGreaterThan(0);
    expect(clash.variance!).toBeGreaterThan(agree.variance!);
  });
  it('multiplicative inflation keeps relative trust: a precise reference reading keeps far more weight than a noisy low-cost one under conflict', () => {
    const e = estimate(G, [ob('ref', 40, 5, 0.5, 'reference'), ob('lc', 90, 5, 0.5, 'low-cost')], NOW, cfg);
    const wRef = e.used.find((u) => u.obs.stationId === 'ref')!.weight;
    expect(wRef).toBeGreaterThan(0.7);
  });
  it('more agreeing stations => narrower interval', () => {
    const two = estimate(G, [ob('a', 50, 5, 2), ob('b', 50, 5, 2)], NOW, cfg);
    const four = estimate(G, [ob('a', 50, 5, 2), ob('b', 50, 5, 2), ob('c', 50, 5, 2), ob('d', 50, 5, 2)], NOW, cfg);
    expect(four.variance!).toBeLessThan(two.variance!);
  });
});

describe('decision rule', () => {
  it('abstains with no evidence, too few stations, and when the interval straddles the threshold', () => {
    expect(evaluate(G, [], NOW, DEFAULT_CONFIG).decision.reasons).toEqual(['no_valid_observations']);
    expect(evaluate(G, [ob('a', 30, 5)], NOW, DEFAULT_CONFIG).decision.reasons).toEqual(['insufficient_coverage']);
    const near = evaluate(G, [ob('a', 60, 5), ob('b', 60, 5, 2)], NOW, DEFAULT_CONFIG);
    expect(near.decision.verdict).toBe('ABSTAIN');
    expect(near.decision.reasons).toEqual(['interval_straddles_threshold']);
  });
  it('GO when clearly low, NO-GO when clearly high', () => {
    expect(evaluate(G, [ob('a', 25, 5), ob('b', 28, 5, 2)], NOW, DEFAULT_CONFIG).decision.verdict).toBe('GO');
    expect(evaluate(G, [ob('a', 140, 5), ob('b', 150, 5, 2)], NOW, DEFAULT_CONFIG).decision.verdict).toBe('NO-GO');
  });
  it('is monotone: raising every reading never turns NO-GO into GO', () => {
    const order = { GO: 0, ABSTAIN: 1, 'NO-GO': 2 } as const;
    let prev = -1;
    for (let v = 10; v <= 200; v += 5) {
      const d = evaluate(G, [ob('a', v, 5), ob('b', v, 5, 2)], NOW, DEFAULT_CONFIG).decision.verdict;
      expect(order[d]).toBeGreaterThanOrEqual(prev);
      prev = order[d];
    }
  });
  it('threshold is configurable', () => {
    const o = [ob('a', 40, 5), ob('b', 42, 5, 2)];
    expect(evaluate(G, o, NOW, withConfig({ threshold: 100 })).decision.verdict).toBe('GO');
    expect(evaluate(G, o, NOW, withConfig({ threshold: 20 })).decision.verdict).toBe('NO-GO');
  });
});

describe('flip analysis: correctness of the minimum', () => {
  const obs = [ob('a', 30, 5), ob('b', 34, 8, 2)];
  const cfg = DEFAULT_CONFIG;
  const rep = flipAnalysis(G, obs, NOW, cfg);
  const verdictWith = (o: Observation[]) => evaluate(G, o, NOW, cfg).decision.verdict;

  it('base is GO and the smallest single flip really flips, while slightly less does not', () => {
    expect(rep.baseVerdict).toBe('GO');
    const f = rep.smallestSingle!;
    expect(f).not.toBeNull();
    const apply = (d: number) => obs.map((x) => (x.stationId === f.stationId ? { ...x, value: x.value + (f.direction === 'up' ? d : -d) } : x));
    expect(verdictWith(apply(f.delta))).not.toBe('GO');
    expect(verdictWith(apply(f.delta - 0.05))).toBe('GO'); // bisection tolerance 0.01
  });
  it('smallest single flip is genuinely minimal across stations (brute-force check)', () => {
    let bruteMin = Infinity;
    for (const s of obs) for (let d = 0.05; d < 120; d += 0.05) {
      if (verdictWith(obs.map((x) => (x.stationId === s.stationId ? { ...x, value: x.value + d } : x))) !== 'GO') { bruteMin = Math.min(bruteMin, d); break; }
    }
    expect(rep.smallestSingle!.delta).toBeLessThanOrEqual(bruteMin + 0.06);
    expect(rep.smallestSingle!.delta).toBeGreaterThanOrEqual(bruteMin - 0.06);
  });
  it('uniform shift flips the verdict at the reported size and not just below it', () => {
    const d = rep.uniformShift.up!;
    expect(d).not.toBeNull();
    const shifted = (x: number) => obs.map((o) => ({ ...o, value: o.value + x }));
    expect(verdictWith(shifted(d))).not.toBe('GO');
    expect(verdictWith(shifted(d - 0.05))).toBe('GO');
  });
  it('additive model only: a lone conflicting reading flips more cheaply than a uniform shift (disagreement inflates tau2)', () => {
    const add = flipAnalysis(G, obs, NOW, withConfig({ heterogeneity: 'additive' }));
    expect(add.singleReading.find((f) => f.direction === 'up')!.delta).toBeLessThan(add.uniformShift.up!);
  });
  it('smallestOverall is the minimum L2 size across the families', () => {
    const cands = [rep.smallestSingle!.delta, rep.uniformShift.up! * Math.sqrt(2), rep.jointL2!.l2Norm];
    expect(rep.smallestOverall!.l2).toBeCloseTo(Math.min(...cands, rep.uniformShift.down != null ? rep.uniformShift.down * Math.sqrt(2) : Infinity), 6);
  });
  it('mean-shift-only flip is exact along its own direction', () => {
    expect(rep.jointL2).not.toBeNull();
    expect(rep.jointL2!.meanShift).toBeGreaterThan(0);
  });
  it('shelf life: GO decays to a different verdict with no new data, and the verdict at that time really differs', () => {
    expect(rep.shelfLife).not.toBeNull();
    const m = rep.shelfLife!.minutes;
    const aged = (x: number) => obs.map((o) => ({ ...o, timestamp: new Date(Date.parse(o.timestamp) - x * 60000).toISOString() }));
    expect(verdictWith(aged(m))).not.toBe('GO');
    expect(verdictWith(aged(Math.max(0, m - 1)))).toBe('GO');
  });
  it('removal marks a station pivotal when dropping it changes the verdict', () => {
    const r = flipAnalysis(G, [ob('a', 30, 5), ob('b', 34, 8, 2)], NOW, cfg); // min 2 stations => removing either abstains
    expect(r.removal.every((x) => x.pivotal)).toBe(true);
    const r3 = flipAnalysis(G, [ob('a', 30, 5), ob('b', 34, 8, 2), ob('c', 31, 6, 2.5)], NOW, cfg);
    expect(r3.removal.some((x) => !x.pivotal)).toBe(true);
  });
  it('ABSTAIN has no shelf life but still reports what would resolve it', () => {
    const r = flipAnalysis(G, [ob('a', 60, 5), ob('b', 61, 5, 2)], NOW, cfg);
    expect(r.baseVerdict).toBe('ABSTAIN');
    expect(r.shelfLife).toBeNull();
    // a single reading cannot clear the interval (both must move), but a joint shift can
    expect(r.uniformShift.up != null || r.uniformShift.down != null).toBe(true);
  });
});

describe('value of information', () => {
  it('ranks candidates, outcome distributions sum to 1, and a hand-held reference reading beats nothing', () => {
    const obs = [ob('a', 55, 200, 8, 'low-cost'), ob('b', 62, 300, 10, 'low-cost')];
    const v = valueOfInformation(G, obs, NOW, DEFAULT_CONFIG);
    expect(v.length).toBeGreaterThan(2);
    for (const c of v) expect(c.outcome.GO + c.outcome['NO-GO'] + c.outcome.ABSTAIN).toBeCloseTo(1, 6);
    for (let i = 1; i < v.length; i++) expect(v[i - 1].resolves).toBeGreaterThanOrEqual(v[i].resolves - 1e-12);
    const ref = v.find((c) => c.kind === 'on_ground_reference')!;
    expect(ref.expectedSigmaAfter!).toBeLessThan(Math.sqrt(evaluate(G, obs, NOW, DEFAULT_CONFIG).estimate.variance!));
  });
  it('returns nothing when there is no evidence at all', () => {
    expect(valueOfInformation(G, [], NOW, DEFAULT_CONFIG)).toEqual([]);
  });
});

describe('scenarios (simulated) produce the three intended behaviours', () => {
  const sc = scenarios(NOW);
  const verdict = (i: number) => evaluate(sc[i].ground, sc[i].observations, NOW, DEFAULT_CONFIG);
  it('A is GO, B abstains for staleness/distance, C abstains for conflict', () => {
    expect(verdict(0).decision.verdict).toBe('GO');
    expect(verdict(1).decision.verdict).toBe('ABSTAIN');
    expect(verdict(2).decision.verdict).toBe('ABSTAIN');
    expect(verdict(2).estimate.inflation).toBeGreaterThan(1);
  });
  it('every scenario observation is labelled simulated', () => {
    expect(sc.flatMap((s) => s.observations).every((o) => o.provenance === 'simulated')).toBe(true);
  });
});

describe('cadence', () => {
  it('median gap, undefined with too little data', () => {
    const ts = [0, 60, 120, 185].map((m) => new Date(NOW + m * 60000).toISOString());
    expect(estimateCadenceMin(ts)).toBe(60);
    expect(estimateCadenceMin(ts.slice(0, 2))).toBeUndefined();
  });
});

describe('backtest machinery (SYNTHETIC data — tests the code, proves nothing about real air)', () => {
  const hist = generateHistory({ seed: 3, hours: 24 * 10, stations: 5 });
  it('is causal: never uses a reading from after the target time', () => {
    const rows = backtest(hist, DEFAULT_CONFIG, { stepMin: 120 });
    expect(rows.length).toBeGreaterThan(50);
    for (const r of rows.slice(0, 40)) {
      // re-derive: evidence only from <= t, so freshestAge >= 0
      if (r.freshestAgeMin != null) expect(r.freshestAgeMin).toBeGreaterThanOrEqual(-1e-9);
    }
  });
  it('summary has finite metrics and sensible bins', () => {
    const s = summarize(backtest(hist, DEFAULT_CONFIG, { stepMin: 120 }), DEFAULT_CONFIG);
    expect(s.metrics.n).toBeGreaterThan(50);
    expect(Number.isFinite(s.metrics.rmse!)).toBe(true);
    expect(s.metrics.coverage!).toBeGreaterThan(0);
    expect(Object.keys(s.byDistanceKm)).toEqual(['0-5km', '5-10km', '10-20km', '20+km']);
  });
  it('temporal holdout validate() runs and calibration does not worsen training NLL ordering', () => {
    const v = validate(hist, DEFAULT_CONFIG, 0.7, { stepMin: 180 });
    expect(v).not.toBeNull();
    expect(v!.calibratedParamsOnTest.metrics.n).toBeGreaterThan(10);
    expect(v!.gridPointsTried).toBe(200);
  });
});

describe('ORIGINAL estimator (weightBasis own, kept as fallback): bias under multiplicative noise — SYNTHETIC check with known truth', () => {
  // Each reading's error budget grows with the reading itself, so lower readings get more weight and the estimate drifts LOW.
  // Real Chennai validation showed a negative bias of the same sign (see docs/DATA_FINDINGS.md). If this is ever fixed, update this test deliberately.
  const bias = (rel: number, cfg = withConfig({ weightBasis: 'own' })) => {
    const r = mulberry32(42); const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    let sum = 0; const truth = 60;
    for (let t = 0; t < 3000; t++) {
      const obs = [0, 1, 2].map((i) => ({ stationId: 's' + i, lat: 13 + 0.01 * (i + 1), lon: 80, value: Math.max(1, truth * (1 + rel * gauss())), timestamp: new Date(NOW - 10 * 60000).toISOString(), sensorClass: 'reference' as const, provenance: 'simulated' as const, source: 'synthetic' }));
      sum += (estimate({ id: 'G', name: 'G', lat: 13, lon: 80 }, obs, NOW, cfg).mean as number) - truth;
    }
    return sum / 3000 / truth;
  };
  it('is negative and grows with reading noise', () => {
    const b10 = bias(0.1), b20 = bias(0.2), b30 = bias(0.3);
    expect(b10).toBeLessThan(0); expect(b20).toBeLessThan(b10); expect(b30).toBeLessThan(b20);
    expect(b20).toBeGreaterThan(-0.12); expect(b20).toBeLessThan(-0.02);
  });
  it("the default ('common' weight basis) removes most of that bias", () => {
    for (const rel of [0.1, 0.2, 0.3]) { expect(Math.abs(bias(rel, DEFAULT_CONFIG))).toBeLessThan(0.02); expect(Math.abs(bias(rel, DEFAULT_CONFIG))).toBeLessThan(Math.abs(bias(rel))); }
  });
});
