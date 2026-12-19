import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG, evaluate, evidenceAt, liveStatus, localEvidence, mergeDuplicateSites, nearestFreshNonLocal, scenarios, tierOf, verdictTimeline,
} from '../src';
import type { LiveGroundSnapshot, LiveStation, ReplayDataset, ReplayPoint } from '../src';

/** All fixtures in this file are SYNTHETIC and exist to test gating/labelling logic. */
const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();
const VLR = { id: 'VLR', name: 'Vellore ground (placeholder)', lat: 12.9692, lon: 79.1559, coordsVerified: false };
const st = (o: Partial<LiveStation> & { stationId: string }): LiveStation => ({
  locationId: 1, name: o.stationId, lat: 12.97, lon: 79.16, distKm: 5, tier: 'local', sensorClass: 'reference', provider: 'CPCB', isMobile: false,
  value: 40, obsUtc: iso(NOW - H), problem: null, ...o,
});
const snap = (stations: LiveStation[]): LiveGroundSnapshot => ({ ground: VLR, stations });

describe('tiers', () => {
  it('local ≤25, regional ≤100, distant ≤200, beyond = none', () => {
    expect([0, 25, 25.01, 100, 100.5, 200, 200.1, -1, NaN].map(tierOf)).toEqual(['local', 'local', 'regional', 'regional', 'distant', 'distant', null, null, null]);
  });
});

describe('Vellore must never use distant readings as local evidence', () => {
  const chennaiLike = [
    st({ stationId: 'openaq:chn1', name: 'Arumbakkam, Chennai', distKm: 114.8, tier: 'distant', value: 71, obsUtc: iso(NOW - H) }),
    st({ stationId: 'openaq:chn2', name: 'Perungudi, Chennai', distKm: 117, tier: 'distant', value: 58, obsUtc: iso(NOW - H) }),
    st({ stationId: 'openaq:chittoor', name: 'Chittoor', distKm: 26.9, tier: 'regional', value: 103, obsUtc: iso(NOW - H) }),
  ];
  it('regional and distant stations produce NO evidence, so the engine abstains with "no valid observations"', () => {
    const g = snap([...chennaiLike, st({ stationId: 'openaq:old', distKm: 7.1, value: 78, obsUtc: iso(NOW - 9000 * H) })]);
    const obs = localEvidence(g);
    expect(obs.map((o) => o.stationId)).toEqual(['openaq:old']); // only the (stale) LOCAL station is even offered
    const e = evaluate(VLR, obs, NOW, DEFAULT_CONFIG);
    expect(e.decision.verdict).toBe('ABSTAIN'); expect(e.decision.reasons).toEqual(['no_valid_observations']);
    expect(e.estimate.excluded[0].reason).toBe('stale');
  });
  it('even if a far station were handed to the engine it would be dropped by distance', () => {
    const far = { stationId: 'x', lat: 13.0664, lon: 80.2112, value: 71, timestamp: iso(NOW - H), sensorClass: 'reference' as const, provenance: 'measured' as const, source: 's' };
    expect(evaluate(VLR, [far], NOW, DEFAULT_CONFIG).estimate.excluded[0].reason).toBe('too_far');
  });
  it('mobile, duplicate-record, invalid and missing readings are never evidence', () => {
    const g = snap([
      st({ stationId: 'mobile', isMobile: true }), st({ stationId: 'dup', duplicateOf: 'ok' }), st({ stationId: 'nulls', value: null }),
      st({ stationId: 'badts', obsUtc: 'garbage' }), st({ stationId: 'neg', value: -5 }), st({ stationId: 'ok' }),
    ]);
    expect(localEvidence(g).map((o) => o.stationId)).toEqual(['ok']);
  });
  it('local evidence is labelled "measured"; it can never be mistaken for replay or simulated', () => {
    expect(localEvidence(snap([st({ stationId: 'a' })])).every((o) => o.provenance === 'measured')).toBe(true);
  });
});

describe('live gating uses MEASUREMENT time, never retrieval time', () => {
  it('fresh local observation → live', () => { expect(liveStatus(snap([st({ stationId: 'a', obsUtc: iso(NOW - 1.5 * H) })]), NOW).state).toBe('live'); });
  it('old observation → stale, with the real age in the reason', () => {
    const s = liveStatus(snap([st({ stationId: 'a', obsUtc: iso(NOW - 375 * 24 * H) })]), NOW);
    expect(s.state).toBe('stale'); expect(s.reason).toMatch(/375 days/); expect(s.freshestAgeHours).toBeGreaterThanOrEqual(9000);
  });
  it('a snapshot retrieved just now with an old measurement is NOT live (retrieval time is irrelevant)', () => {
    const g = snap([st({ stationId: 'a', obsUtc: iso(NOW - 5 * H) })]); // "retrieved" at NOW, measured 5 h ago
    expect(liveStatus(g, NOW, 3).state).toBe('stale');
    expect(liveStatus(g, NOW, 6).state).toBe('live'); // the threshold is configurable
  });
  it('the same snapshot becomes stale as time passes at the viewer', () => {
    const g = snap([st({ stationId: 'a', obsUtc: iso(NOW - 1 * H) })]);
    expect(liveStatus(g, NOW).state).toBe('live'); expect(liveStatus(g, NOW + 4 * H).state).toBe('stale');
  });
  it('no valid local reading → none; regional readings do not make a ground live', () => {
    expect(liveStatus(snap([]), NOW).state).toBe('none');
    expect(liveStatus(snap([st({ stationId: 'r', tier: 'regional', distKm: 50 })]), NOW).state).toBe('none');
  });
  it('the nearest fresh non-local station is available for the explanation only', () => {
    const g = snap([st({ stationId: 'r', tier: 'regional', distKm: 27 }), st({ stationId: 'd', tier: 'distant', distKm: 115 })]);
    expect(nearestFreshNonLocal(g, NOW)?.stationId).toBe('r');
  });
});

describe('historical replay', () => {
  const site = (key: string, lat: number): ReplayDataset['sites'][number] => ({ key, name: key, lat, lon: 79.15, sensorClass: 'reference', provider: 'CPCB', locationIds: [1], sensorIds: [1], cadenceMin: 60, mergedFrom: [] });
  // two sites; site B has a REAL-style outage between hour 10 and hour 40 (a gap that must be preserved, not filled)
  const hours = (a: number, b: number, v: number): ReplayPoint[] => Array.from({ length: b - a + 1 }, (_, i) => [NOW + (a + i) * H, v, 100] as ReplayPoint);
  const ds: ReplayDataset = {
    meta: { id: 't', title: 'test replay', ground: VLR, periodFromUtc: iso(NOW), periodToUtc: iso(NOW + 60 * H), generatedAtUtc: iso(NOW), source: 'synthetic test', provenance: 'replay', qcPolicy: 'standard', qcSummary: {}, duplicates: [], download: {}, notes: [] },
    sites: [site('A', 12.99), site('B', 12.95)],
    series: { A: hours(0, 60, 30), B: [...hours(0, 10, 32), ...hours(40, 60, 28)] },
    excluded: { A: [[NOW + 20 * H, 999, 'isolated_spike']], B: [] },
  };
  it('shows only what had been reported by time t — never the future', () => {
    const e = evidenceAt(ds, NOW + 5 * H);
    expect(e).toHaveLength(2); expect(e.every((o) => Date.parse(o.timestamp) <= NOW + 5 * H)).toBe(true);
    expect(evidenceAt(ds, NOW - H)).toEqual([]); // before the first record there is no evidence
  });
  it('during an outage the last real reading keeps ageing and is not replaced by a made-up one', () => {
    const e = evidenceAt(ds, NOW + 30 * H).find((o) => o.stationId === 'B')!;
    expect(e.timestamp).toBe(iso(NOW + 10 * H)); expect(e.value).toBe(32);
    const ev = evaluate(VLR, evidenceAt(ds, NOW + 30 * H), NOW + 30 * H, DEFAULT_CONFIG);
    expect(ev.estimate.used.map((u) => u.obs.stationId)).toEqual(['A']);              // B is excluded as stale…
    expect(ev.estimate.excluded.find((x) => x.obs.stationId === 'B')?.reason).toBe('stale');
    expect(ev.decision.reasons).toEqual(['insufficient_coverage']);                  // …so with one site the engine abstains
  });
  it('the timeline reproduces the outage as ABSTAIN and a decision when both sites report', () => {
    const tl = verdictTimeline(ds, NOW + 2 * H, NOW + 58 * H, H, DEFAULT_CONFIG);
    expect(tl.find((x) => x.t === NOW + 5 * H)?.verdict).toBe('GO');
    expect(tl.find((x) => x.t === NOW + 30 * H)?.verdict).toBe('ABSTAIN');
    expect(tl.find((x) => x.t === NOW + 55 * H)?.verdict).toBe('GO');
  });
  it('replay observations are always labelled "replay" (never measured or simulated) and QC-excluded values never appear as evidence', () => {
    for (const t of [5, 30, 55]) expect(evidenceAt(ds, NOW + t * H).every((o) => o.provenance === 'replay')).toBe(true);
    expect(evidenceAt(ds, NOW + 20 * H).some((o) => o.value === 999)).toBe(false);
  });
});

describe('duplicate physical sites', () => {
  const p = (t: number, v: number): ReplayPoint => [t, v, 100];
  it('two records at the same coordinates are one site: newer record wins, disagreements are counted', () => {
    const r = mergeDuplicateSites([
      { key: 'legacy', name: 'V', lat: 12.909494, lon: 79.131861, priority: 1, series: [p(1, 50), p(2, 51), p(3, 52)] },
      { key: 'current', name: 'V', lat: 12.909494, lon: 79.131861, priority: 2, series: [p(3, 60), p(4, 61)] },
      { key: 'other', name: 'S', lat: 12.9527, lon: 79.3039, priority: 1, series: [p(1, 40)] },
    ]);
    expect(r.sites).toHaveLength(2);
    const v = r.sites.find((s) => s.key === 'current')!;
    expect(v.mergedFrom).toEqual(['legacy']); expect(v.series.map((x) => [x[0], x[1]])).toEqual([[1, 50], [2, 51], [3, 60], [4, 61]]); // t=3 from the higher-priority record
    expect(r.duplicates).toEqual([{ kept: 'current', mergedFrom: ['legacy'], reason: expect.stringContaining('share coordinates'), overlappingInstants: 1, conflictingInstants: 1 }]);
  });
  it('distinct sites are never merged', () => {
    expect(mergeDuplicateSites([{ key: 'a', name: 'a', lat: 12.9, lon: 79.1, priority: 1, series: [] }, { key: 'b', name: 'b', lat: 12.95, lon: 79.1, priority: 1, series: [] }]).duplicates).toHaveLength(0);
  });
  it('records that are identical at the same instant are merged without conflicts', () => {
    const r = mergeDuplicateSites([{ key: 'a', name: 'a', lat: 1, lon: 1, priority: 2, series: [p(1, 5)] }, { key: 'b', name: 'b', lat: 1, lon: 1, priority: 1, series: [p(1, 5)] }]);
    expect(r.duplicates[0]).toMatchObject({ overlappingInstants: 1, conflictingInstants: 0 });
  });
});

describe('strict separation of the four data states', () => {
  it('simulated scenarios are always labelled simulated and can never be live', () => {
    const s = scenarios(NOW).flatMap((x) => x.observations);
    expect(s.every((o) => o.provenance === 'simulated')).toBe(true);
    expect(s.every((o) => o.provenance !== 'measured' && o.provenance !== 'replay')).toBe(true);
  });
});
