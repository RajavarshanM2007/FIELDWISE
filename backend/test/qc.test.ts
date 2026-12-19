import { describe, expect, it } from 'vitest';
import { cleanHourly } from '../src/discovery';
import { QC_POLICIES, applyQc, snapStaggered } from '../src/qc';
import type { QcPoint } from '../src/qc';
import { mulberry32 } from '@fieldwise/engine';

/** SYNTHETIC test points — they exercise the QC rules only. */
const H = 3_600_000, T0 = Date.UTC(2025, 5, 1);
const pt = (hourOffset: number, value: number, cov: number | null = 100, minute = 0): QcPoint => ({
  ms: T0 + hourOffset * H + minute * 60_000, value,
  rec: { value, periodFromUtc: null, periodToUtc: null, units: 'µg/m³', expectedCount: 4, observedCount: cov == null ? null : Math.round((cov / 100) * 4), percentCoverage: cov },
});
const series = (vals: number[], cov = 100): QcPoint[] => vals.map((v, i) => pt(i, v, cov));
const reconcile = (input: number, c: { staggeredDropped: number; excluded: number; retained: number }) => expect(input).toBe(c.staggeredDropped + c.excluded + c.retained);

describe('QC policies are explicit, documented and ordered by strictness', () => {
  it('every policy documents its reasoning; strict ≥ standard ≥ lenient in what it excludes', () => {
    for (const p of Object.values(QC_POLICIES)) expect(p.justification.length).toBeGreaterThan(0);
    expect(QC_POLICIES.strict.excludeCoverageBelowPct!).toBeGreaterThan(QC_POLICIES.standard.excludeCoverageBelowPct!);
    expect(QC_POLICIES.standard.excludeCoverageBelowPct).not.toBeNull();
    expect(QC_POLICIES.lenient.excludeCoverageBelowPct).toBeNull();
    expect(QC_POLICIES.raw.snapStaggered).toBe(false);
  });
});

describe('coverage', () => {
  const data = [pt(0, 30, 100), pt(1, 31, 25), pt(2, 32, 60), pt(3, 33, 100), pt(4, 34, null)];
  it('standard excludes <50 %, keeps missing coverage metadata; lenient and raw keep everything', () => {
    const s = applyQc(data, QC_POLICIES.standard);
    expect(s.excluded.map((e) => e.point.value)).toEqual([31]);
    expect(s.retained).toHaveLength(4); // unknown coverage is not treated as bad
    expect(applyQc(data, QC_POLICIES.lenient).retained).toHaveLength(5);
    expect(applyQc(data, QC_POLICIES.raw).retained).toHaveLength(5);
    expect(applyQc(data, QC_POLICIES.lenient).counts.flagged.low_coverage).toBe(1);
  });
  it('strict excludes <75 %', () => { expect(applyQc(data, QC_POLICIES.strict).excluded.map((e) => e.point.value).sort()).toEqual([31, 32]); });
});

describe('high values: flag everything, exclude only what the policy says', () => {
  const sustained = [40, 45, 520, 560, 610, 580, 50, 45].map((v, i) => pt(i, v)); // a real multi-hour episode
  const spike = [40, 45, 42, 900, 41, 44, 43, 40].map((v, i) => pt(i, v));         // one isolated reading
  it('an isolated spike is excluded by standard; a sustained high episode is kept (flagged)', () => {
    const a = applyQc(spike, QC_POLICIES.standard);
    expect(a.excluded.map((e) => [e.point.value, e.reasons])).toEqual([[900, ['isolated_spike']]]);
    const b = applyQc(sustained, QC_POLICIES.standard);
    expect(b.excluded).toHaveLength(0);
    expect(b.flaggedRetained.map((x) => x.point.value).sort()).toEqual([520, 560, 580, 610]);
  });
  it('lenient and raw never delete a high value; strict deletes all of them', () => {
    expect(applyQc(spike, QC_POLICIES.lenient).retained).toHaveLength(8);
    expect(applyQc(spike, QC_POLICIES.raw).retained).toHaveLength(8);
    expect(applyQc(sustained, QC_POLICIES.strict).excluded).toHaveLength(4);
  });
  it('a high value with too few neighbours is flagged but not deleted (no basis to call it isolated)', () => {
    const lone = applyQc([pt(0, 800)], QC_POLICIES.standard);
    expect(lone.retained).toHaveLength(1); expect(lone.counts.flagged.high_value).toBe(1);
  });
});

describe('stuck sensor runs and staggered windows', () => {
  it('a run of ≥6 identical values is flagged by standard, excluded by strict', () => {
    const d = series([20, 33, 33, 33, 33, 33, 33, 41]);
    expect(applyQc(d, QC_POLICIES.standard).counts.flagged.stuck_value).toBe(6);
    expect(applyQc(d, QC_POLICIES.standard).excluded).toHaveLength(0);
    expect(applyQc(d, QC_POLICIES.strict).excluded).toHaveLength(6);
  });
  it('half-hour-staggered windows (rolling hourly means at :00 and :30) are reduced to one record per hour, keeping the one closest to the hour', () => {
    const d = [pt(0, 10, 100, 0), pt(0, 11, 100, 30), pt(1, 12, 100, 0), pt(1, 13, 100, 30), pt(2, 14, 100, 0)];
    const { kept, dropped } = snapStaggered(d);
    expect(kept.map((p) => p.value)).toEqual([10, 12, 14]); expect(dropped.map((p) => p.value).sort()).toEqual([11, 13]);
    expect(applyQc(d, QC_POLICIES.raw).retained).toHaveLength(5); // raw keeps them
    expect(applyQc(d, QC_POLICIES.standard).counts.staggeredDropped).toBe(2);
  });
  it('a series that is consistently aligned at :30 (as real CPCB hourly data is in UTC) is NOT thinned', () => {
    const d = [0, 1, 2, 3, 4].map((h) => pt(h, 20 + h, 100, 30));
    const { kept, dropped } = snapStaggered(d);
    expect(kept).toHaveLength(5); expect(dropped).toHaveLength(0);
  });
});

describe('accounting: every record is retained, excluded or snapped away — never lost', () => {
  it('holds for every policy on messy random data', () => {
    const r = mulberry32(5);
    const d: QcPoint[] = [];
    for (let h = 0; h < 400; h++) d.push(pt(h, r() < 0.02 ? 700 + r() * 200 : 10 + r() * 90, r() < 0.1 ? 25 : 100, r() < 0.2 ? 30 : 0));
    for (const p of Object.values(QC_POLICIES)) { const o = applyQc(d, p); expect(o.counts.input).toBe(400); reconcile(400, o.counts); expect(o.retained.length + o.excluded.length).toBe(400 - o.counts.staggeredDropped); }
  });
  it('structural problems are counted BEFORE QC (invalid timestamps, negatives, exact duplicates) and negatives are never retained', () => {
    const rec = (t: string | null, v: number) => ({ value: v, periodFromUtc: null, periodToUtc: t, units: 'µg/m³', expectedCount: null, observedCount: null, percentCoverage: 100 });
    const t = (h: number) => new Date(T0 + h * H).toISOString();
    const c = cleanHourly([rec(t(0), 10), rec(t(0), 10), rec(t(1), -8), rec('bogus', 5), rec(t(2), 12)], T0 + 100 * H, 3);
    expect(c.w.duplicatesDropped).toBe(1); expect(c.w.invalidValues).toBe(1); expect(c.w.invalidTimestamps).toBe(1);
    expect(applyQc(c.points, QC_POLICIES.raw).retained.every((p) => p.value >= 0)).toBe(true);
  });
});
