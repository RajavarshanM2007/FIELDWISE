import { describe, expect, it } from 'vitest';
import { generateHistory } from '@fieldwise/engine';
import { OpenAQError, OpenAQ } from '../src/openaq';
import type { Fetcher } from '../src/openaq';
import { D, G, H, NOW, api, at, cfg, emptyDb, iso, noSleep, resp, series, server, sid, suitableDb } from './fakeApi';
import type { Db } from './fakeApi';
import { assessSuitability, bestOverlapWindow, cleanHourly, clusterSites, overlapStats, runDiscovery, sensorStatus, toIst, DEFAULT_THRESHOLDS } from '../src/discovery';
import type { Cache, DiscoveryConfig } from '../src/discovery';
import { csvCell, markdownReport, observationsCsv, stationsCsv } from '../src/report';
import { NotRealDataError, assertRealOnly, runRealValidation } from '../../scripts/lib/validation';

/**
 * EVERYTHING IN THIS FILE IS SYNTHETIC TEST DATA served by an in-memory fake of the OpenAQ API.
 * It is never written to data/ and is never passed to a validation that would present it as real.
 */
describe('client error handling', () => {
  it('401 and 403 are typed auth errors and are not retried', async () => {
    for (const [status, kind] of [[401, 'auth'], [403, 'forbidden']] as const) {
      const db = emptyDb(); db.status = { '/locations': status };
      const a = api(db);
      await expect(a.verifyAuth()).rejects.toMatchObject({ kind, status });
      expect(db.log).toHaveLength(1);
    }
  });
  it('404 and 422 are typed and not retried; 422 carries the API detail', async () => {
    const db = emptyDb(); db.status = { '/locations/5': 404, '/locations': 422 };
    await expect(api(db).location(5)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(api(db).locationsNear(1, 1, 5)).rejects.toMatchObject({ kind: 'invalid_request', message: expect.stringContaining('forced failure') });
    expect(db.log).toEqual(['/locations/5', '/locations']);
  });
  it('429 is retried with exponential backoff and then succeeds', async () => {
    const sleeps: number[] = []; let n = 0;
    const f: Fetcher = async () => (++n <= 2 ? resp(429) : resp(200, { results: [] }));
    const a = new OpenAQ('k3y-secret', f, 0, { sleep: async (ms) => { sleeps.push(ms); }, jitter: () => 0, baseDelayMs: 1000 });
    await expect(a.verifyAuth()).resolves.toMatchObject({ ok: true });
    expect(sleeps).toEqual([1000, 2000]); expect(n).toBe(3);
  });
  it('429 honours Retry-After', async () => {
    const sleeps: number[] = []; let n = 0;
    const f: Fetcher = async () => (++n === 1 ? resp(429, {}, { 'retry-after': '7' }) : resp(200, { results: [] }));
    await new OpenAQ('k', f, 0, { sleep: async (ms) => { sleeps.push(ms); }, jitter: () => 0 }).verifyAuth();
    expect(sleeps).toEqual([7000]);
  });
  it('persistent 429 gives up with a typed rate_limited error after maxRetries+1 attempts; 5xx retried too', async () => {
    let n = 0; const f: Fetcher = async () => { n++; return resp(429); };
    await expect(new OpenAQ('k', f, 0, { ...noSleep, maxRetries: 2 }).verifyAuth()).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(n).toBe(3);
    let m = 0; const g: Fetcher = async () => (++m < 3 ? resp(503) : resp(200, { results: [] }));
    await expect(new OpenAQ('k', g, 0, noSleep).verifyAuth()).resolves.toBeTruthy();
  });
  it('network failure is retried then typed', async () => {
    const f: Fetcher = async () => { throw new Error('ECONNRESET'); };
    await expect(new OpenAQ('k', f, 0, { ...noSleep, maxRetries: 1 }).verifyAuth()).rejects.toMatchObject({ kind: 'network' });
  });
  it('the API key never appears in error messages', async () => {
    const db = emptyDb(); db.status = { '/locations': 500 };
    try { await new OpenAQ('k3y-secret', server(db), 0, { ...noSleep, maxRetries: 0 }).verifyAuth(); } catch (e) { expect((e as Error).message).not.toContain('k3y'); expect(e).toBeInstanceOf(OpenAQError); }
  });
});

describe('pagination', () => {
  it('collects every page of hourly records', async () => {
    const db = emptyDb(); db.hours[5] = series(NOW - 5 * H, NOW, (i) => i);
    const r = await api(db).hours(5, iso(NOW - D), iso(NOW), 2);
    expect(r.records).toHaveLength(5); expect(r.pages).toBe(3); expect(r.truncated).toBe(false);
  });
  it('reports truncation if the page cap is hit', async () => {
    const db = emptyDb(); db.hours[5] = series(NOW - 10 * H, NOW, (i) => i);
    const r = await api(db).hours(5, iso(NOW - D), iso(NOW), 2, 2);
    expect(r.truncated).toBe(true); expect(r.records).toHaveLength(4);
  });
});

describe('record cleaning', () => {
  const rec = (t: string | null, v: number, units: string | null = 'µg/m³') => ({ value: v, periodFromUtc: null, periodToUtc: t, units, expectedCount: null, observedCount: null, percentCoverage: null });
  it('counts invalid timestamps and invalid values instead of dropping them silently', () => {
    const c = cleanHourly([rec('garbage', 5), rec(null, 5), rec(iso(NOW + D), 5), rec(iso(NOW - H), -4), rec(iso(NOW - H), 5000), rec(iso(NOW - 2 * H), 10)], NOW, 3);
    expect(c.w.invalidTimestamps).toBe(3); expect(c.w.invalidValues).toBe(2); expect(c.points).toHaveLength(1);
  });
  it('de-duplicates: identical repeats are dropped, conflicting repeats are counted and the first wins', () => {
    const t = iso(NOW - H);
    const c = cleanHourly([rec(t, 10), rec(t, 10), rec(t, 99)], NOW, 3);
    expect(c.points).toHaveLength(1); expect(c.points[0].value).toBe(10); expect(c.w.duplicatesDropped).toBe(1); expect(c.w.conflictingDuplicates).toBe(1);
  });
  it('finds gaps and the median cadence', () => {
    const c = cleanHourly([1, 2, 3, 10, 11].map((h) => rec(iso(NOW - (20 - h) * H), 5)), NOW, 3);
    expect(c.w.gapCount).toBe(1); expect(c.w.longestGapHours).toBe(7); expect(c.w.medianGapMin).toBe(60);
  });
  it('flags non-µg/m³ units', () => { expect(cleanHourly([rec(iso(NOW - H), 5, 'ppm')], NOW, 3).w.unitMismatch).toBe(true); });
});

describe('discovery: edge cases from the brief', () => {
  it('no stations found → insufficient, no observations, no validation result', async () => {
    const r = await runDiscovery(api(emptyDb()), cfg());
    expect(r.locationsDiscovered).toBe(0); expect(r.sensors).toHaveLength(0);
    expect(r.selectedWindow?.assessment.classification).toBe('insufficient');
    expect(r.allObservationRows).toHaveLength(0);
    expect(runRealValidation(r.selectedObservations, { classification: 'insufficient' })).toMatchObject({ ran: false });
    expect(markdownReport(r)).toContain('INSUFFICIENT');
  });
  it('a station with no PM2.5 sensor is listed separately and excluded from PM2.5 analysis', async () => {
    const db = emptyDb(); db.locs.push({ id: 7, name: 'Gas only', ...at(1), pm25: false, others: ['no2', 'pm10'] });
    const r = await runDiscovery(api(db), cfg());
    expect(r.sensors).toHaveLength(0);
    expect(r.locationsWithoutPm25).toEqual([{ id: 7, name: 'Gas only', parameters: ['no2', 'pm10'] }]);
    expect(stationsCsv(r)).toContain('no-pm25-sensor');
  });
  it('a station with no recent measurement: value is null (never zero), status from last-date metadata', async () => {
    const db = emptyDb(); db.locs.push({ id: 8, name: 'Silent', ...at(1), first: iso(NOW - 900 * D), last: iso(NOW - 3 * D) });
    db.latest[8] = []; db.sensor[sid(8)] = { first: iso(NOW - 900 * D), last: iso(NOW - 3 * D) };
    const s = (await runDiscovery(api(db), cfg())).sensors[0];
    expect(s.latest?.value).toBeNull(); expect(s.latest?.problem).toMatch(/no latest record/); expect(s.has24h).toBe(false); expect(s.has7d).toBe(true); expect(s.status).toBe('last-7d');
  });
  it('historical-only station (like a 2022 station): dormant, no recent window data, not eligible', async () => {
    const db = emptyDb(); db.locs.push({ id: 358451, name: 'Vasanthapuram, Vellore - TNPCB', lat: 12.9, lon: 79.1, first: '2022-10-11T00:00:00Z', last: '2022-10-31T00:00:00Z' });
    db.latest[358451] = [{ sensorsId: sid(358451), value: 55, datetime: { utc: '2022-10-31T00:00:00Z' } }]; db.sensor[sid(358451)] = { first: '2022-10-11T00:00:00Z', last: '2022-10-31T00:00:00Z' };
    const r = await runDiscovery(api(db), cfg({ extraLocationIds: [358451] }));
    const s = r.sensors[0];
    expect(s.explicitlyInspected).toBe(true); expect(s.status).toBe('dormant'); expect(s.has30d).toBe(false); expect(s.latest?.ageHours).toBeGreaterThan(24 * 365 * 4);
    expect(s.windows[0].skipped).toMatch(/no data in this window/); expect(s.validationEligible).toBe(false);
    expect(db.log.filter((p) => p.endsWith('/hours'))).toHaveLength(0); // no pointless history request
  });
  it('invalid latest timestamps / null values / future timestamps are reported, not used', async () => {
    const db = emptyDb();
    for (const [id, row] of [[11, { sensorsId: sid(11), value: 9, datetime: { utc: 'garbage' } }], [12, { sensorsId: sid(12), value: null, datetime: { utc: iso(NOW - H) } }], [13, { sensorsId: sid(13), value: 9, datetime: { utc: iso(NOW + 5 * D) } }]] as const) {
      db.locs.push({ id, name: `L${id}`, ...at(id - 10) }); db.latest[id] = [row];
    }
    const r = await runDiscovery(api(db), cfg());
    const by = Object.fromEntries(r.sensors.map((s) => [s.locationId, s]));
    expect(by[11].latest?.problem).toMatch(/invalid observation timestamp/); expect(by[12].latest?.problem).toMatch(/not as zero/); expect(by[13].latest?.problem).toMatch(/future/);
    for (const s of r.sensors) { expect(s.latest?.value).toBeNull(); expect(s.has24h).toBe(false); }
  });
  it('missing metadata: no coordinates, unknown instrument class, no provider', async () => {
    const db = emptyDb();
    db.locs.push({ id: 21, name: 'No coords', lat: null, lon: null }, { id: 22, name: 'Mystery', ...at(1), isMonitor: null, provider: null });
    const r = await runDiscovery(api(db), cfg({ extraLocationIds: [21] }));
    expect(r.locationsSkippedNoCoordinates).toEqual([{ id: 21, name: 'No coords' }]);
    const mystery = r.sensors.find((s) => s.locationId === 22)!;
    expect(mystery.instrumentClass).toBe('unknown'); expect(mystery.notes.join()).toMatch(/does not state/); expect(mystery.provider).toBeNull();
    const nc = r.sensors.find((s) => s.locationId === 21)!;
    expect(nc.nearestKm).toBeNull(); expect(nc.validationEligible).toBe(false);
  });
  it('instrument class comes only from isMonitor metadata', async () => {
    const db = emptyDb(); db.locs.push({ id: 31, name: 'Ref', ...at(1), isMonitor: true }, { id: 32, name: 'LC', ...at(2), isMonitor: false });
    const r = await runDiscovery(api(db), cfg());
    expect(r.sensors.map((s) => [s.locationId, s.instrumentClass]).sort()).toEqual([[31, 'reference'], [32, 'low-cost']]);
    expect(r.summary).toMatchObject({ referenceSensors: 1, lowCostSensors: 1 });
  });
  it('progressive radii: counts per ground and found-within bucket are recorded; duplicates across radii are merged', async () => {
    const db = emptyDb(); db.locs.push({ id: 41, name: 'Near', ...at(0.5) }, { id: 42, name: 'Mid', ...at(4) }, { id: 43, name: 'Far', ...at(20) });
    const r = await runDiscovery(api(db), cfg());
    expect(r.locationsDiscovered).toBe(3);
    expect(r.coverage[0].locationsByRadius).toEqual({ '1km': 1, '5km': 2, '10km': 2, '25km': 3 });
    expect(Object.fromEntries(r.sensors.map((s) => [s.locationId, s.foundWithinKm.A]))).toEqual({ 41: 1, 42: 5, 43: 25 });
    expect(r.coverage[0].nearestPm25?.name).toBe('Near');
  });
  it('one failing location lookup does not destroy the rest; the error is recorded', async () => {
    const db = suitableDb(3); db.latest[1001] = 'fail';
    const r = await runDiscovery(new OpenAQ('k3y-secret', server(db), 0, { ...noSleep, maxRetries: 0 }), cfg());
    expect(r.errors.some((e) => e.step === 'latest' && e.target === '1001')).toBe(true);
    expect(r.sensors).toHaveLength(3); expect(r.allObservationRows.length).toBeGreaterThan(0);
    expect(r.sensors.find((s) => s.locationId === 1001)!.latest?.problem).toMatch(/latest endpoint failed/);
  });
  it('timestamps: IST conversion and observation age come from the measurement time, not retrieval time', async () => {
    expect(toIst(Date.UTC(2026, 0, 1, 0, 0, 0))).toBe('2026-01-01 05:30:00 IST');
    const db = emptyDb(); db.locs.push({ id: 51, name: 'S', ...at(1) }); db.latest[51] = [{ sensorsId: sid(51), value: 33, datetime: { utc: iso(NOW - 5 * H) } }];
    const l = (await runDiscovery(api(db), cfg())).sensors[0].latest!;
    expect(l.ageHours).toBeCloseTo(5, 5); expect(l.obsUtc).toBe(iso(NOW - 5 * H)); expect(l.retrievedAtUtc).toBe(iso(NOW)); expect(l.obsUtc).not.toBe(l.retrievedAtUtc);
  });
});

describe('suitability for real-data backtest', () => {
  it('four independent sites, 30 days hourly → suitable, and the real validation runs', async () => {
    const r = await runDiscovery(api(suitableDb(4)), cfg());
    expect(r.selectedWindow?.label).toBe('recent');
    expect(r.selectedWindow?.assessment.classification).toBe('suitable');
    expect(r.selectedWindow!.assessment.alignedHours3).toBeGreaterThan(600);
    expect(r.sensors.every((s) => s.validationEligible)).toBe(true);
    expect(r.sensors[0].nativeCadenceMin).toBe(15);
    const v = runRealValidation(r.selectedObservations, { classification: 'suitable', windowLabel: 'recent' });
    expect(v.ran).toBe(true); expect(v.output!.test.fromIso).toBeTruthy(); expect(v.output!.provenance).toMatch(/real/);
  });
  it('two sites only → insufficient, with the reason stated', async () => {
    const r = await runDiscovery(api(suitableDb(2)), cfg());
    expect(r.selectedWindow?.assessment.classification).toBe('insufficient');
    expect(r.selectedWindow!.assessment.reasons.join()).toMatch(/Only 2 geographically distinct/);
    expect(runRealValidation(r.selectedObservations, { classification: 'insufficient' }).ran).toBe(false);
  });
  it('three sites with only ~3 days overlap → partial', () => {
    const t = (n: number) => Array.from({ length: n }, (_, i) => NOW - i * H);
    const a = assessSuitability([{ key: 'a', lat: 12.9, lon: 79.1, timesMs: t(100) }, { key: 'b', lat: 12.95, lon: 79.1, timesMs: t(100) }, { key: 'c', lat: 13, lon: 79.1, timesMs: t(100) }]);
    expect(a.classification).toBe('partial'); expect(a.reasons[0]).toMatch(/exploratory/i);
  });
  it('co-located twins count as ONE site (not independent evidence)', () => {
    const t = Array.from({ length: 400 }, (_, i) => NOW - i * H);
    const a = assessSuitability([{ key: 'a', lat: 12.9, lon: 79.1, timesMs: t }, { key: 'twin', lat: 12.9001, lon: 79.1001, timesMs: t }, { key: 'b', lat: 13, lon: 79.1, timesMs: t }]);
    expect(a.distinctSites).toBe(2); expect(a.classification).toBe('insufficient');
    expect([...clusterSites([{ key: 'a', lat: 1, lon: 1 }, { key: 'b', lat: 1.0001, lon: 1 }], 0.5).values()]).toEqual(['a', 'a']);
  });
  it('sites that never report at the same time are not aligned', () => {
    const mk = (off: number) => Array.from({ length: 200 }, (_, i) => NOW - (i * 3 + off) * H);
    const a = assessSuitability([{ key: 'a', lat: 12.9, lon: 79.1, timesMs: mk(0) }, { key: 'b', lat: 12.95, lon: 79.1, timesMs: mk(1) }, { key: 'c', lat: 13, lon: 79.1, timesMs: mk(2) }]);
    expect(a.distinctSites).toBe(3); expect(a.alignedHours3).toBe(0); expect(a.classification).toBe('insufficient');
  });
  it('recent window empty but three sensors overlapped historically → fetches the historical window and says so', async () => {
    const db = emptyDb(); const oldEnd = NOW - 4 * 365 * D, oldStart = oldEnd - 60 * D;
    for (let i = 0; i < 3; i++) {
      const id = 2000 + i; db.locs.push({ id, name: `Old ${i}`, ...at(2 + i * 2, i), first: iso(oldStart), last: iso(oldEnd) });
      db.latest[id] = []; db.sensor[sid(id)] = { first: iso(oldStart), last: iso(oldEnd) };
      db.hours[sid(id)] = series(oldStart, oldEnd, (k) => 30 + i * 4 + Math.sin(k / 10) * 5);
    }
    const r = await runDiscovery(api(db), cfg());
    expect(r.windows.map((w) => w.label)).toEqual(['recent', 'historical-overlap']);
    expect(r.windows[0].assessment.classification).toBe('insufficient');
    expect(r.selectedWindow?.label).toBe('historical-overlap'); expect(r.selectedWindow?.assessment.classification).toBe('suitable');
    expect(markdownReport(r)).toMatch(/historical/);
    expect(r.selectedObservations.every((o) => o.provenance === 'replay')).toBe(true);
  });
  it('bestOverlapWindow picks the window with the most overlapping sensors (newest on ties)', () => {
    const w = bestOverlapWindow([{ key: 'a', fromMs: 0, toMs: 100 * D }, { key: 'b', fromMs: 0, toMs: 100 * D }, { key: 'c', fromMs: 95 * D, toMs: 400 * D }, { key: 'd', fromMs: 0, toMs: 100 * D }], 30 * D, 500 * D)!;
    expect(w.keys.sort()).toEqual(['a', 'b', 'd']); expect(w.toMs).toBe(100 * D);
    expect(bestOverlapWindow([], 30 * D, NOW)).toBeNull();
  });
});

describe('conflicting station readings', () => {
  it('overlap stats count hours in which stations disagree strongly', () => {
    const a = new Map([[1, 20], [2, 22], [3, 25]]), b = new Map([[1, 21], [2, 95], [3, 24]]);
    const o = overlapStats([{ key: 'a', byHour: a }, { key: 'b', byHour: b }]);
    expect(o[0]).toMatchObject({ overlappingHours: 3, conflictHours: 1 });
  });
  it('conflicting stations do not hide data: they are still counted and reported in the window overlap', async () => {
    const db = suitableDb(3); db.hours[sid(1000)] = series(NOW - 30 * D, NOW, () => 20); db.hours[sid(1001)] = series(NOW - 30 * D, NOW, () => 120);
    const r = await runDiscovery(api(db), cfg());
    const pair = r.windows[0].overlap.find((p) => (p.a === 'openaq:1000' && p.b === 'openaq:1001'))!;
    expect(pair.conflictHours).toBeGreaterThan(600);
  });
});

describe('real/synthetic separation', () => {
  it('validation refuses simulated or modified data', () => {
    expect(() => assertRealOnly(generateHistory({ seed: 1, hours: 50 }))).toThrow(NotRealDataError);
    expect(() => runRealValidation(generateHistory({ seed: 1, hours: 100 }), { classification: 'suitable' })).toThrow(NotRealDataError);
    const real = [{ stationId: 'x', lat: 1, lon: 1, value: 5, timestamp: iso(NOW), sensorClass: 'unknown' as const, provenance: 'replay' as const, source: 's', modified: true }];
    expect(() => assertRealOnly(real)).toThrow(NotRealDataError);
  });
  it('everything discovery emits is provenance "replay"', async () => {
    const r = await runDiscovery(api(suitableDb(3)), cfg());
    expect(r.allObservationRows.length).toBeGreaterThan(0);
    expect(r.allObservationRows.every((o) => o.provenance === 'replay')).toBe(true);
    expect(r.selectedObservations.every((o) => o.provenance === 'replay' && !o.modified)).toBe(true);
    expect(() => assertRealOnly(r.selectedObservations)).not.toThrow();
  });
});

describe('caching and exports', () => {
  it('a warm cache avoids repeating metadata/history requests but never caches latest readings', async () => {
    const store = new Map<string, any>();
    const cache: Cache = { async get(k) { return store.get(k); }, async set(k, v) { store.set(k, v); } };
    const db1 = suitableDb(3); await runDiscovery(api(db1), cfg(), cache);
    const db2 = suitableDb(3); await runDiscovery(api(db2), cfg(), cache);
    expect(db2.log.filter((p) => p.endsWith('/hours')).length).toBe(0);
    expect(db2.log.filter((p) => p === '/locations').length).toBe(0);
    expect(db2.log.filter((p) => p.endsWith('/latest')).length).toBe(3);
  });
  it('CSV neutralises formula injection and quotes special characters', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`); expect(csvCell('a,b')).toBe('"a,b"'); expect(csvCell(null)).toBe(''); expect(csvCell(12.5)).toBe('12.5'); expect(csvCell(-3)).toBe('-3');
  });
  it('CSV/markdown exports contain the expected columns and no API key', async () => {
    const r = await runDiscovery(api(suitableDb(3)), cfg());
    const s = stationsCsv(r), o = observationsCsv(r), m = markdownReport(r);
    expect(s.split('\n')[0]).toContain('latestObsIST'); expect(o.split('\n')[0]).toContain('obsTimeIST'); expect(o.split('\n')[1]).toContain('replay');
    for (const text of [s, o, m, JSON.stringify(r)]) expect(text).not.toContain('k3y-secret');
    expect(m).toContain('## Station summary'); expect(m).toContain('## Historical availability');
  });
  it('sensor status buckets', () => {
    const t = DEFAULT_THRESHOLDS;
    expect([1, 10, 100, 500, 5000, null].map((h) => sensorStatus(h, t))).toEqual(['live', 'recent', 'last-7d', 'last-30d', 'dormant', 'no-readings']);
  });
});
