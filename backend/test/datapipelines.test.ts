import { describe, expect, it } from 'vitest';
import { evaluate, DEFAULT_CONFIG, evidenceAt, liveStatus, localEvidence } from '@fieldwise/engine';
import { buildReplayDataset } from '../../scripts/lib/replay-build';
import { runChennaiValidation } from '../../scripts/lib/chennai';
import { buildLiveSnapshot } from '../../scripts/lib/live';
import { D, H, G, NOW, api, at, cfg, emptyDb, iso, series, sid, suitableDb } from './fakeApi';
import type { Db } from './fakeApi';

/**
 * All API data below comes from the in-memory SYNTHETIC fake. These tests verify the BUILDERS (what they keep, drop, label and
 * refuse) — they say nothing about real air quality, and none of it is ever written to the project's data/ or web/public/.
 */
const Y25 = { from: Date.UTC(2025, 0, 1), to: Date.UTC(2025, 11, 31, 23, 59, 59) };
const ground = { id: 'VLR', name: 'Vellore ground (placeholder)', lat: G.lat, lon: G.lon, coordsVerified: false };

/** two real-style sites + a legacy duplicate record of the first site that only has 2022 data */
function velloreLikeDb(): Db {
  const db = emptyDb();
  const a = at(7, 0), b = at(12, 6);
  db.locs.push(
    { id: 3409349, name: 'Site A (current record)', ...a, provider: 'CPCB', first: '2025-02-18T20:30:00Z', last: '2025-12-09T06:30:00Z' },
    { id: 358451, name: 'Site A (legacy record)', ...a, provider: 'caaqm', first: '2022-09-13T12:00:00Z', last: '2022-10-31T01:45:00Z' },
    { id: 3409351, name: 'Site B', ...b, provider: 'CPCB', first: '2025-02-18T20:30:00Z', last: '2025-10-31T04:45:00Z' },
  );
  const mk = (loc: number, from: string, to: string, f: (i: number) => number, cov = (_: number) => 100) => {
    db.hours[sid(loc)] = series(Date.parse(from), Date.parse(to), f).map((r, i) => ({ ...r, coverage: { percentCoverage: cov(i) } }));
    db.sensor[sid(loc)] = { first: from, last: to };
  };
  // site A: an outage of 12 days in July that must remain a gap; a few poor-coverage hours and one isolated spike
  mk(3409349, '2025-02-18T20:30:00Z', '2025-12-09T06:30:00Z', (i) => (i === 3000 ? 950 : 35 + (i % 9)), (i) => (i % 400 === 0 ? 25 : 100));
  db.hours[sid(3409349)] = db.hours[sid(3409349)].filter((r: any) => { const t = Date.parse(r.period.datetimeTo.utc); return t < Date.UTC(2025, 6, 1) || t > Date.UTC(2025, 6, 13); });
  mk(3409351, '2025-02-18T20:30:00Z', '2025-10-31T04:45:00Z', (i) => 40 + (i % 11));
  mk(358451, '2022-09-13T12:00:00Z', '2022-10-31T01:45:00Z', () => 20);
  return db;
}

describe('Vellore replay dataset builder', () => {
  it('keeps real timestamps/values and the outage, merges the duplicate record, excludes QC rejects visibly, and claims no validation', async () => {
    const ds = await buildReplayDataset(api(velloreLikeDb()), { id: 'v25', title: 'Real Replay — Vellore 2025', ground, fromMs: Y25.from, toMs: Y25.to, nowMs: NOW, extraLocationIds: [358451] });
    expect(ds.meta.provenance).toBe('replay');
    expect(ds.sites).toHaveLength(2);
    const a = ds.sites.find((s) => s.key === 'openaq:3409349')!;
    expect(a.mergedFrom).toEqual(['openaq:358451']); expect(a.locationIds).toEqual([3409349, 358451]);
    expect(ds.meta.duplicates).toHaveLength(1);
    expect((ds.series['openaq:3409349'] ?? []).every((p) => p[0] >= Y25.from)).toBe(true); // the 2022 legacy data is outside the window
    // the 12-day outage is still a gap of ~12 days between consecutive retained points
    const t = ds.series['openaq:3409349'].map((p) => p[0]);
    const gap = Math.max(...t.slice(1).map((x, i) => x - t[i]));
    expect(gap).toBeGreaterThan(11 * D);
    // QC rejects are kept separately, with reasons, and never appear in the evidence series
    const ex = ds.excluded['openaq:3409349'];
    expect(ex.some((e) => /isolated_spike/.test(e[2]))).toBe(true); expect(ex.some((e) => /low_coverage/.test(e[2]))).toBe(true);
    expect(ds.series['openaq:3409349'].some((p) => p[1] === 950)).toBe(false);
    const qc = ds.meta.qcSummary['openaq:3409349'] as any;
    expect(qc.input).toBe(qc.retained + qc.excluded + qc.staggeredDropped);
    expect(ds.meta.notes.join(' ')).toMatch(/NOT enough for the 3-site/);
    expect(ds.meta.notes.join(' ')).toMatch(/placeholder/);
  });
  it('replaying the dataset: the outage shows as ABSTAIN, normal operation as a decision, and nothing is invented', async () => {
    const ds = await buildReplayDataset(api(velloreLikeDb()), { id: 'v25', title: 't', ground, fromMs: Y25.from, toMs: Y25.to, nowMs: NOW });
    const during = Date.UTC(2025, 6, 8), normal = Date.UTC(2025, 4, 10);
    const e1 = evaluate(ground, evidenceAt(ds, during), during, DEFAULT_CONFIG);
    expect(e1.estimate.used.map((u) => u.obs.stationId)).not.toContain('openaq:3409349'); // site A is silent
    expect(e1.decision.verdict).toBe('ABSTAIN');
    const e2 = evaluate(ground, evidenceAt(ds, normal), normal, DEFAULT_CONFIG);
    expect(e2.estimate.used).toHaveLength(2); // both real sites are reporting, so evidence exists (the verdict itself depends on the values)
    for (const o of evidenceAt(ds, normal)) expect(o.provenance).toBe('replay');
  });
  it('a sensor with no data in the period is not downloaded', async () => {
    const db = velloreLikeDb(); const before = db.log.length;
    await buildReplayDataset(api(db), { id: 'v25', title: 't', ground, fromMs: Y25.from, toMs: Y25.to, nowMs: NOW });
    expect(db.log.slice(before).filter((p) => p === `/sensors/${sid(358451)}/hours`)).toHaveLength(0);
  });
});

describe('Chennai external validation', () => {
  const chn = { id: 'CHN', name: 'Chennai demo ground', lat: G.lat, lon: G.lon, historyDays: 30 };
  const run = (db: Db, policies?: any[]) => runChennaiValidation(api(db), { ground: chn, nowMs: NOW, policies, log: () => {} });

  it('re-runs discovery fresh, runs the backtest under each QC policy, and labels everything Chennai / not Vellore / real replay', async () => {
    const db = suitableDb(5);
    // poison two sensors with poor-coverage and spike records so the policies visibly differ
    for (const id of [1000, 1001]) db.hours[sid(id)] = db.hours[sid(id)].map((r: any, i: number) => ({ ...r, value: i % 50 === 0 ? 900 : r.value, coverage: { percentCoverage: i % 7 === 0 ? 25 : i % 11 === 0 ? 60 : 100 } }));
    const out = await run(db, ['raw', 'standard', 'strict']);
    expect(out.refusal).toBeNull(); const o = out.output!;
    expect(o.label).toBe('Chennai external validation'); expect(o.notVellore).toBe(true); expect(o.provenance).toMatch(/real historical/); expect(o.ground.id).toBe('CHN');
    expect(o.suitability.classification).toBe('suitable'); expect(o.suitability.distinctSites).toBe(5); // freshly computed here, not copied from anywhere
    expect(o.results.map((r) => r.policy)).toEqual(['raw', 'standard', 'strict']); expect(o.primaryPolicy).toBe('standard');
    const [raw, std, strict] = o.results;
    expect(raw.counts.excluded).toBe(0); expect(std.counts.excluded).toBeGreaterThan(0); expect(strict.counts.excluded).toBeGreaterThan(std.counts.excluded);
    for (const r of o.results) { expect(r.counts.input).toBe(r.counts.retained + r.counts.excluded + r.counts.staggeredDropped); expect(r.validation).not.toBeNull(); }
    const v = std.validation!;
    expect(v.test.fromIso > v.train.toIso || v.test.fromIso === v.train.toIso).toBe(true); // temporal holdout
    expect(v.calibratedParamsOnTest.metrics.mae).not.toBeNull(); expect(v.calibratedParamsOnTest.baselineMetrics.mae).not.toBeNull();
    expect(o.caveats.join(' ')).toMatch(/does not validate FIELDWISE in Vellore/); expect(o.caveats.join(" ")).toMatch(/ESTIMATOR HISTORY/); expect(o.caveats.join(" ")).toMatch(/not a blind test/);
    expect(o.dataset.sensors).toHaveLength(5); expect(o.dataset.apiFailures).toEqual([]);
  }, 120_000);

  it('refuses to produce validation numbers when fresh discovery says the data is insufficient', async () => {
    const out = await run(suitableDb(2));
    expect(out.output).toBeNull(); expect(out.refusal).toMatch(/INSUFFICIENT/);
  });

  it('sensors with only a handful of records do not count as sites', async () => {
    const db = suitableDb(2);
    for (const id of [3000, 3001]) { db.locs.push({ id, name: `Sparse ${id}`, ...at(3 + (id - 3000), 2), first: iso(NOW - 40 * D), last: iso(NOW - H) }); db.hours[sid(id)] = series(NOW - 3 * H, NOW, () => 30); db.sensor[sid(id)] = { first: iso(NOW - 40 * D), last: iso(NOW - H) }; db.latest[id] = []; }
    const out = await run(db);
    expect(out.output).toBeNull(); expect(out.discovery.windows[0].assessment.distinctSites).toBe(2); expect(out.discovery.windows[0].assessment.sparseSensors).toBe(2);
  });
});

describe('live snapshot builder', () => {
  const live = async (db: Db) => buildLiveSnapshot(api(db), [{ id: 'VLR', name: 'V', lat: G.lat, lon: G.lon }], NOW);

  it('tiers stations, keeps MEASUREMENT time (not retrieval time), and never lets regional stations count as local evidence', async () => {
    const db = emptyDb();
    db.locs.push(
      { id: 1, name: 'Local old', ...at(7), last: iso(NOW - 9000 * H) },
      { id: 2, name: 'Regional fresh', ...at(40), last: iso(NOW - H) }, // ~44 km north
      { id: 3, name: 'Distant fresh', ...at(150), last: iso(NOW - H) },
    );
    db.latest[1] = [{ sensorsId: sid(1), value: 78, datetime: { utc: iso(NOW - 9000 * H) } }];
    db.latest[2] = [{ sensorsId: sid(2), value: 103, datetime: { utc: iso(NOW - H) } }];
    db.latest[3] = [{ sensorsId: sid(3), value: 55, datetime: { utc: iso(NOW - H) } }];
    const s = await live(db); const g = s.grounds[0];
    expect(s.retrievedAtUtc).toBe(iso(NOW));
    const byName = Object.fromEntries(g.stations.map((x) => [x.name, x]));
    expect(byName['Local old'].tier).toBe('local'); expect(byName['Regional fresh'].tier).toBe('regional'); expect(byName['Distant fresh'].tier).toBe('distant');
    expect(byName['Local old'].obsUtc).toBe(iso(NOW - 9000 * H)); expect(byName['Local old'].obsUtc).not.toBe(s.retrievedAtUtc);
    expect(liveStatus(g, NOW).state).toBe('stale'); // fresh REGIONAL data does not make a ground live
    const ev = evaluate({ id: 'VLR', name: 'V', lat: G.lat, lon: G.lon }, localEvidence(g), NOW, DEFAULT_CONFIG);
    expect(ev.decision.verdict).toBe('ABSTAIN');
    expect(localEvidence(g).map((o) => o.stationId)).toEqual(['openaq:1']);
  });

  it('a fresh local station makes the ground live', async () => {
    const db = emptyDb(); db.locs.push({ id: 1, name: 'A', ...at(3), last: iso(NOW - H) }, { id: 2, name: 'B', ...at(5, 2), last: iso(NOW - 2 * H) });
    db.latest[1] = [{ sensorsId: sid(1), value: 40, datetime: { utc: iso(NOW - H) } }]; db.latest[2] = [{ sensorsId: sid(2), value: 44, datetime: { utc: iso(NOW - 2 * H) } }];
    const g = (await live(db)).grounds[0];
    expect(liveStatus(g, NOW).state).toBe('live'); expect(localEvidence(g)).toHaveLength(2);
  });

  it('duplicate OpenAQ records of one physical site are marked, and only the newer one is evidence', async () => {
    const db = emptyDb(); const p = at(7);
    db.locs.push({ id: 10, name: 'Legacy', ...p, provider: 'caaqm', last: iso(NOW - 1000 * H) }, { id: 11, name: 'Current', ...p, provider: 'CPCB', last: iso(NOW - 2 * H) });
    db.latest[10] = [{ sensorsId: sid(10), value: 62, datetime: { utc: iso(NOW - 1000 * H) } }]; db.latest[11] = [{ sensorsId: sid(11), value: 50, datetime: { utc: iso(NOW - 2 * H) } }];
    const g = (await live(db)).grounds[0];
    expect(g.stations.find((s) => s.name === 'Legacy')!.duplicateOf).toBe('openaq:11');
    expect(g.stations.find((s) => s.name === 'Current')!.duplicateOf ?? null).toBeNull();
    expect(localEvidence(g).map((o) => o.stationId)).toEqual(['openaq:11']);
  });

  it('missing, invalid and future observations are recorded as problems, never as readings', async () => {
    const db = emptyDb();
    for (const [id, row] of [[1, null], [2, { sensorsId: sid(2), value: null, datetime: { utc: iso(NOW - H) } }], [3, { sensorsId: sid(3), value: 9, datetime: { utc: 'garbage' } }], [4, { sensorsId: sid(4), value: 9, datetime: { utc: iso(NOW + 9 * D) } }]] as const) {
      db.locs.push({ id, name: `L${id}`, ...at(id, id) }); db.latest[id] = row ? [row] : [];
    }
    const g = (await live(db)).grounds[0];
    expect(g.stations).toHaveLength(4);
    for (const s of g.stations) { expect(s.value).toBeNull(); expect(s.obsUtc).toBeNull(); expect(s.problem).toBeTruthy(); }
    expect(liveStatus(g, NOW).state).toBe('none'); expect(localEvidence(g)).toEqual([]);
  });

  it('a failing latest request is recorded and does not lose the other stations', async () => {
    const db = emptyDb(); db.locs.push({ id: 1, name: 'A', ...at(3), last: iso(NOW - H) }, { id: 2, name: 'B', ...at(4, 1), last: iso(NOW - H) });
    db.latest[1] = 'fail'; db.latest[2] = [{ sensorsId: sid(2), value: 40, datetime: { utc: iso(NOW - H) } }];
    const s = await buildLiveSnapshot(new (await import('../src/openaq')).OpenAQ('k', (await import('./fakeApi')).server(db), 0, { sleep: async () => {}, maxRetries: 0 }), [{ id: 'VLR', name: 'V', lat: G.lat, lon: G.lon }], NOW);
    expect(s.grounds[0].stations.find((x) => x.name === 'A')!.problem).toMatch(/latest failed/); expect(s.grounds[0].stations.find((x) => x.name === 'B')!.value).toBe(40);
    expect(s.failures.length).toBeGreaterThan(0);
  });
});

describe('configuration', () => {
  it('discovery config still works for a ground with coordsVerified=false (placeholder grounds are allowed, just labelled)', async () => {
    const r = await (await import('../src/discovery')).runDiscovery(api(emptyDb()), cfg(), undefined);
    expect(r.locationsDiscovered).toBe(0);
    expect(H).toBe(3_600_000);
  });
});
