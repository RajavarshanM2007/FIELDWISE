import type { HourlyRecord } from './openaq';

/**
 * QUALITY CONTROL for hourly PM2.5 aggregates — explicit, configurable, and reported.
 *
 * Principles
 *  - Structural problems (unparseable/future timestamp, non-finite or negative value, exact duplicate) are handled before this
 *    module (see cleanHourly in discovery.ts). A negative concentration is impossible and the engine rejects it, so it is
 *    never "retained" under any policy.
 *  - Suspicious-but-possible values are FLAGGED, not silently deleted. Whether a flag also EXCLUDES depends on the policy.
 *  - Every record is accounted for:  input = staggeredDropped + excluded + retained  (checked in tests).
 *  - Policies are compared on real validation data rather than argued about: pick one a priori (`standard`), report all.
 */
export type Flag = 'low_coverage' | 'high_value' | 'isolated_spike' | 'stuck_value';
export type ExclusionReason = 'low_coverage' | 'isolated_spike' | 'high_value' | 'stuck_value';

export interface QcPolicy {
  id: 'raw' | 'lenient' | 'standard' | 'strict';
  label: string;
  /** hour windows that are half-hour-staggered (…:00 and …:30 period ends): keep one record per hour */
  snapStaggered: boolean;
  /** exclude records whose OpenAQ percentCoverage is below this (null = never exclude on coverage) */
  excludeCoverageBelowPct: number | null;
  /** flag high values at/above this µg/m³ */
  highAtOrAbove: number;
  /** exclude a high value only if it is an isolated spike (≥ spikeRatio × the median of nearby readings) */
  excludeIsolatedSpikes: boolean;
  /** exclude every high value regardless of context */
  excludeAllHigh: boolean;
  spikeRatio: number;
  spikeNeighbourHours: number;
  /** a run of ≥ this many identical non-zero consecutive values is flagged as a possibly frozen sensor */
  stuckRunLength: number;
  excludeStuck: boolean;
  justification: string[];
}

export const FLAG_COVERAGE_PCT = 50; // flagging threshold used by every policy for reporting

export const QC_POLICIES: Record<QcPolicy['id'], QcPolicy> = {
  raw: {
    id: 'raw', label: 'Raw (structural validity only)', snapStaggered: false, excludeCoverageBelowPct: null, highAtOrAbove: 500, excludeIsolatedSpikes: false, excludeAllHigh: false,
    spikeRatio: 3, spikeNeighbourHours: 3, stuckRunLength: 6, excludeStuck: false,
    justification: ['Baseline. Only impossible/unparseable values and exact duplicates are removed. Used to show how much QC matters.'],
  },
  lenient: {
    id: 'lenient', label: 'Lenient (flag, exclude nothing extra)', snapStaggered: true, excludeCoverageBelowPct: null, highAtOrAbove: 500, excludeIsolatedSpikes: false, excludeAllHigh: false,
    spikeRatio: 3, spikeNeighbourHours: 3, stuckRunLength: 6, excludeStuck: false,
    justification: ['Staggered half-hour windows are reduced to one record per hour so a station is not counted twice.', 'Low-coverage, high, spike and stuck values are flagged for reporting but kept.'],
  },
  standard: {
    id: 'standard', label: 'Standard (chosen a priori as primary)', snapStaggered: true, excludeCoverageBelowPct: 50, highAtOrAbove: 500, excludeIsolatedSpikes: true, excludeAllHigh: false,
    spikeRatio: 3, spikeNeighbourHours: 3, stuckRunLength: 6, excludeStuck: false,
    justification: [
      'Coverage < 50 %: an hourly value built from fewer than half of its expected samples (e.g. 1 of 4 quarter-hour readings) is a weak estimate of the hour.',
      'High values (≥ 500 µg/m³, about twice the top 250 µg/m³ "severe" AQI breakpoint) are flagged. They are excluded only if isolated — ≥ 3× the median of the other readings within ±3 h — because genuine extreme episodes persist across hours while instrument artefacts usually do not.',
      'Frozen-sensor runs (≥ 6 identical values) are flagged but kept: identical low values can be real in clean air.',
    ],
  },
  strict: {
    id: 'strict', label: 'Strict (exclude all flagged)', snapStaggered: true, excludeCoverageBelowPct: 75, highAtOrAbove: 500, excludeIsolatedSpikes: true, excludeAllHigh: true,
    spikeRatio: 3, spikeNeighbourHours: 3, stuckRunLength: 6, excludeStuck: true,
    justification: ['Coverage < 75 % (fewer than 3 of 4 samples) excluded.', 'Every value ≥ 500 µg/m³ excluded even if sustained (may remove real extreme episodes).', 'Stuck runs excluded.'],
  },
};

export interface QcPoint { ms: number; value: number; rec: HourlyRecord }
export interface QcCounts {
  policy: QcPolicy['id']; input: number; staggeredDropped: number; excluded: number; retained: number; flaggedRetained: number;
  excludedBy: Partial<Record<ExclusionReason, number>>; flagged: Partial<Record<Flag, number>>;
}
export interface QcOutput { retained: QcPoint[]; excluded: { point: QcPoint; reasons: ExclusionReason[] }[]; flaggedRetained: { point: QcPoint; flags: Flag[] }[]; counts: QcCounts }

const H = 3_600_000;
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Keep, for each clock hour, the record whose period end is closest to that hour (prefers exactly on the hour). */
export function snapStaggered(points: QcPoint[]): { kept: QcPoint[]; dropped: QcPoint[] } {
  const best = new Map<number, QcPoint>(), dropped: QcPoint[] = [];
  for (const p of points) {
    const bin = Math.round(p.ms / H), cur = best.get(bin);
    if (!cur) { best.set(bin, p); continue; }
    const dp = Math.abs(p.ms - bin * H), dc = Math.abs(cur.ms - bin * H);
    const pickNew = dp < dc || (dp === dc && (p.rec.percentCoverage ?? 0) > (cur.rec.percentCoverage ?? 0));
    if (pickNew) { dropped.push(cur); best.set(bin, p); } else dropped.push(p);
  }
  return { kept: [...best.values()].sort((a, b) => a.ms - b.ms), dropped };
}

export function applyQc(points: QcPoint[], policy: QcPolicy): QcOutput {
  const sorted = [...points].sort((a, b) => a.ms - b.ms);
  const { kept, dropped } = policy.snapStaggered ? snapStaggered(sorted) : { kept: sorted, dropped: [] as QcPoint[] };

  // stuck runs
  const stuck = new Set<number>();
  for (let i = 0; i < kept.length;) {
    let j = i; while (j + 1 < kept.length && kept[j + 1].value === kept[i].value && kept[j + 1].ms - kept[j].ms <= 2 * H) j++;
    if (j - i + 1 >= policy.stuckRunLength && kept[i].value > 0) for (let k = i; k <= j; k++) stuck.add(k);
    i = j + 1;
  }

  const retained: QcPoint[] = [], excluded: QcOutput['excluded'] = [], flaggedRetained: QcOutput['flaggedRetained'] = [];
  const excludedBy: QcCounts['excludedBy'] = {}, flagged: QcCounts['flagged'] = {};
  const bump = <T extends string>(m: Partial<Record<T, number>>, k: T) => { m[k] = (m[k] ?? 0) + 1; };

  kept.forEach((p, idx) => {
    const flags: Flag[] = [], why: ExclusionReason[] = [];
    const cov = p.rec.percentCoverage;
    if (cov != null && cov < FLAG_COVERAGE_PCT) flags.push('low_coverage');
    if (policy.excludeCoverageBelowPct != null && cov != null && cov < policy.excludeCoverageBelowPct) why.push('low_coverage');
    if (p.value >= policy.highAtOrAbove) {
      flags.push('high_value');
      const nb = kept.filter((q, k) => k !== idx && Math.abs(q.ms - p.ms) <= policy.spikeNeighbourHours * H).map((q) => q.value);
      const isolated = nb.length >= 2 && p.value >= policy.spikeRatio * Math.max(1, median(nb));
      if (isolated) flags.push('isolated_spike');
      if (policy.excludeAllHigh) why.push('high_value');
      else if (policy.excludeIsolatedSpikes && isolated) why.push('isolated_spike');
    }
    if (stuck.has(idx)) { flags.push('stuck_value'); if (policy.excludeStuck) why.push('stuck_value'); }
    for (const f of flags) bump(flagged, f);
    if (why.length) { excluded.push({ point: p, reasons: why }); for (const r of why) bump(excludedBy, r); }
    else { retained.push(p); if (flags.length) flaggedRetained.push({ point: p, flags }); }
  });

  return { retained, excluded, flaggedRetained, counts: { policy: policy.id, input: points.length, staggeredDropped: dropped.length, excluded: excluded.length, retained: retained.length, flaggedRetained: flaggedRetained.length, excludedBy, flagged } };
}
