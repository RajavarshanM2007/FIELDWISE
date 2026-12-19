import { describe, expect, it } from 'vitest';
import { OpenAQ, OpenAQError } from '../src/openaq';
import type { Fetcher } from '../src/openaq';
import { MemoryStore } from '../src/store';
import { ingest } from '../src/service';
import { makeApi, parseOverrides } from '../src/api';

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const G = { id: 'G1', name: 'Test Ground', lat: 12.97, lon: 79.16, radiusKm: 20 };

// Fixtures follow the documented v3 response shapes. They are shaped test data, NOT recorded real measurements.
const loc = (id: number, lat: number, isMonitor: boolean) => ({ id, name: `Loc ${id}`, coordinates: { latitude: lat, longitude: 79.16 }, isMonitor, isMobile: false, provider: { name: 'ProviderX' }, datetimeLast: { utc: '2026-12-19T11:00:00Z' }, sensors: [{ id: id * 10, parameter: { name: 'pm25' } }, { id: id * 10 + 1, parameter: { name: 'no2' } }] });
const latest = (id: number, value: number, utc: string) => ({ results: [{ sensorsId: id * 10, value, datetime: { utc } }, { sensorsId: id * 10 + 1, value: 5, datetime: { utc } }] });

function fakeFetch(routes: Record<string, () => any>, fail: Set<string> = new Set()): Fetcher {
  return async (url) => {
    const path = new URL(url).pathname.replace('/v3', '');
    if (fail.has(path)) return { ok: false, status: 500, headers: { get: () => null }, json: async () => ({}) };
    const key = Object.keys(routes).find((k) => path === k);
    if (!key) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: (h) => (h === 'x-ratelimit-remaining' ? '55' : null) }, json: async () => routes[key]() };
  };
}

describe('OpenAQ client', () => {
  it('keeps only pm25 sensors with coordinates, maps isMonitor to sensor class, captures rate-limit headers', async () => {
    const f = fakeFetch({ '/locations': () => ({ results: [loc(1, 12.98, true), { id: 9, name: 'no coords', sensors: [{ id: 1, parameter: { name: 'pm25' } }] }, { id: 8, name: 'no pm25', coordinates: { latitude: 1, longitude: 1 }, sensors: [] }] }) });
    const api = new OpenAQ('k', f);
    const st = await api.findStations(12.97, 79.16, 20);
    expect(st).toHaveLength(1);
    expect(st[0]).toMatchObject({ locationId: 1, sensorId: 10, isMonitor: true });
    expect(api.lastRateLimit.remaining).toBe('55');
  });
  it('latest() returns the pm25 reading with its MEASUREMENT time', async () => {
    const api = new OpenAQ('k', fakeFetch({ '/locations/1/latest': () => latest(1, 41.5, '2026-12-19T10:30:00Z') }));
    const o = await api.latest({ locationId: 1, sensorId: 10, name: 'n', lat: 1, lon: 2, provider: 'P', isMonitor: false, isMobile: false, datetimeLastUtc: null });
    expect(o).toMatchObject({ value: 41.5, timestamp: '2026-12-19T10:30:00.000Z', sensorClass: 'low-cost', provenance: 'measured', stationId: 'openaq:1' });
  });
  it('throws a typed error on HTTP failure', async () => {
    const api = new OpenAQ('k', fakeFetch({}, new Set(['/locations'])), 0, { sleep: async () => {}, maxRetries: 1 });
    await expect(api.findStations(1, 1, 5)).rejects.toBeInstanceOf(OpenAQError);
  });
});

describe('ingest + API (in-memory store, fake OpenAQ)', () => {
  const routes = () => ({
    '/locations': () => ({ results: [loc(1, 12.975, true), loc(2, 12.99, false)] }),
    '/locations/1/latest': () => latest(1, 30, new Date(NOW - 10 * 60000).toISOString()),
    '/locations/2/latest': () => latest(2, 34, new Date(NOW - 20 * 60000).toISOString()),
  });
  it('stores observations, links stations, snapshots a decision; re-ingest is idempotent', async () => {
    const store = new MemoryStore();
    const s1 = await ingest(new OpenAQ('k', fakeFetch(routes())), store, [G], NOW);
    expect(s1.G1).toMatchObject({ stations: 2, stored: 2, errors: [] });
    await ingest(new OpenAQ('k', fakeFetch(routes())), store, [G], NOW);
    expect(store.obs.size).toBe(2); // same measurement times => overwritten, not duplicated
    expect(store.decisions[0].verdict).toBe('GO');
  });
  it('a failing station is reported and does not abort the run; a failing ground does not stop others', async () => {
    const store = new MemoryStore();
    const f = fakeFetch(routes(), new Set(['/locations/2/latest']));
    const s = await ingest(new OpenAQ('k', f, 0, { sleep: async () => {}, maxRetries: 0 }), store, [G], NOW);
    expect(s.G1.stored).toBe(1);
    expect(s.G1.errors[0]).toMatch(/latest 2/);
    const s2 = await ingest(new OpenAQ('k', fakeFetch({}, new Set(['/locations'])), 0, { sleep: async () => {}, maxRetries: 0 }), store, [G, { ...G, id: 'G2' }], NOW);
    expect(s2.G1.errors[0]).toMatch(/findStations/);
    expect(s2.G2.errors[0]).toMatch(/findStations/);
  });
  it('API serves evidence/decision, validates overrides, hides internals on error', async () => {
    const store = new MemoryStore();
    await ingest(new OpenAQ('k', fakeFetch(routes())), store, [G], NOW);
    const api = makeApi(store, [G], () => NOW);
    const call = (path: string, q?: Record<string, string>) => api({ rawPath: path, queryStringParameters: q, requestContext: { http: { method: 'GET' } } } as any);

    const list = JSON.parse((await call('/grounds')).body as string);
    expect(list.grounds[0]).toMatchObject({ id: 'G1', verdict: 'GO' });
    const dec = JSON.parse((await call('/grounds/G1/decision')).body as string);
    expect(dec.evaluation.decision.verdict).toBe('GO');
    expect(dec.flip.baseVerdict).toBe('GO');
    expect(dec.mode).toBe('measured');
    const strict = JSON.parse((await call('/grounds/G1/decision', { threshold: '20' })).body as string);
    expect(strict.evaluation.decision.verdict).toBe('NO-GO');
    expect((await call('/grounds/G1/decision', { threshold: 'abc' })).statusCode).toBe(400);
    expect((await call('/grounds/NOPE/decision')).statusCode).toBe(404);
    expect((await call('/nothing')).statusCode).toBe(404);
    expect((await api({ rawPath: '/grounds', requestContext: { http: { method: 'POST' } } } as any)).statusCode).toBe(405);
  });
  it('no data => ABSTAIN, mode none, not an error', async () => {
    const api = makeApi(new MemoryStore(), [G], () => NOW);
    const r = await api({ rawPath: '/grounds/G1/decision', requestContext: { http: { method: 'GET' } } } as any);
    const b = JSON.parse(r.body as string);
    expect(r.statusCode).toBe(200);
    expect(b.mode).toBe('none');
    expect(b.evaluation.decision.reasons).toEqual(['no_valid_observations']);
  });
  it('parseOverrides bounds', () => {
    expect(parseOverrides({ threshold: '55' })).toEqual({ threshold: 55 });
    expect(parseOverrides({ threshold: '-1' })).toHaveProperty('error');
  });
});
