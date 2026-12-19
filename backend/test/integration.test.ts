import { afterEach, describe, expect, it } from 'vitest';
import { OpenAQ } from '../src/openaq';
import type { Fetcher } from '../src/openaq';
import { makeApi } from '../src/api';
import { ingest, ingestFailed } from '../src/service';
import { DynamoStore, MemoryStore } from '../src/store';

// Tests for the integration logic added for the AWS deployment: write minimisation, failure policy, DynamoDB batch retry, API contract.
// Fixtures follow the documented OpenAQ v3 response shapes. They are shaped test data, NOT recorded real measurements.
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const G = { id: 'G1', name: 'Test Ground', lat: 12.97, lon: 79.16, radiusKm: 20 };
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
const routes = (v1 = 30, ts = new Date(NOW - 10 * 60000).toISOString()) => ({
  '/locations': () => ({ results: [loc(1, 12.975, true), loc(2, 12.99, false)] }),
  '/locations/1/latest': () => latest(1, v1, ts),
  '/locations/2/latest': () => latest(2, 34, new Date(NOW - 20 * 60000).toISOString()),
});
const counting = () => {
  const store = new MemoryStore(); const c = { obsWrites: 0, links: 0, decisions: 0 };
  const po = store.putObservations.bind(store), ls = store.linkStation.bind(store), pd = store.putDecision.bind(store);
  store.putObservations = async (o) => { c.obsWrites += o.length; return po(o); };
  store.linkStation = async (g, s) => { c.links++; return ls(g, s); };
  store.putDecision = async (d) => { c.decisions++; return pd(d); };
  return { store, c };
};

describe('ingest write minimisation (DynamoDB writes cost money)', () => {
  it('an unchanged reading is not rewritten, stations are linked once, an unchanged decision is not re-snapshotted', async () => {
    const { store, c } = counting();
    const s1 = await ingest(new OpenAQ('k', fakeFetch(routes())), store, [G], NOW);
    expect(s1.G1).toMatchObject({ stored: 2, unchanged: 0 });
    expect(c).toEqual({ obsWrites: 2, links: 2, decisions: 1 });
    const s2 = await ingest(new OpenAQ('k', fakeFetch(routes())), store, [G], NOW + 30 * 60000);
    expect(s2.G1).toMatchObject({ stored: 0, unchanged: 2, errors: [] });
    expect(c).toEqual({ obsWrites: 2, links: 2, decisions: 1 }); // nothing new written
  });
  it('a new measurement IS written and re-snapshots the decision; an old unchanged snapshot is refreshed after 6 h', async () => {
    const { store, c } = counting();
    await ingest(new OpenAQ('k', fakeFetch(routes())), store, [G], NOW);
    await ingest(new OpenAQ('k', fakeFetch(routes(31, new Date(NOW + 20 * 60000).toISOString()))), store, [G], NOW + 30 * 60000);
    expect(c.obsWrites).toBe(3); expect(c.decisions).toBe(2);
    const before = c.decisions;
    await ingest(new OpenAQ('k', fakeFetch(routes(31, new Date(NOW + 20 * 60000).toISOString()))), store, [G], NOW + 7 * 3_600_000);
    expect(c.decisions).toBe(before + 1);
  });
});

describe('ingest failure policy (EventBridge -> Lambda)', () => {
  const g = (o: Partial<{ stored: number; unchanged: number; errors: string[] }>) => ({ stations: 1, stored: 0, unchanged: 0, errors: [] as string[], ...o });
  it('fails only when every ground failed and nothing was written or confirmed', () => {
    expect(ingestFailed({ A: g({ errors: ['x'] }), B: g({ errors: ['y'] }) })).toBe(true);
    expect(ingestFailed({ A: g({ errors: ['x'] }), B: g({ stored: 2 }) })).toBe(false);   // partial success
    expect(ingestFailed({ A: g({ errors: ['x'], unchanged: 3 }) })).toBe(false);           // some stations confirmed unchanged
    expect(ingestFailed({ A: g({}) })).toBe(false);                                        // no stations, no errors: nothing failed
    expect(ingestFailed({})).toBe(false);
  });
  it('a real total outage produces a failing summary and stores nothing invented', async () => {
    const store = new MemoryStore();
    const s = await ingest(new OpenAQ('k', fakeFetch({}, new Set(['/locations'])), 0, { sleep: async () => {}, maxRetries: 0 }), store, [G, { ...G, id: 'G2' }], NOW);
    expect(ingestFailed(s)).toBe(true); expect(store.obs.size).toBe(0); expect(store.decisions.length).toBe(0);
  });
});

describe('DynamoStore batch writes', () => {
  const cmds = { Put: class { constructor(public i: any) {} }, Query: class { constructor(public i: any) {} }, BatchWrite: class { constructor(public i: any) {} } };
  const obs = (i: number) => ({ stationId: 's' + i, lat: 13, lon: 80, value: 10 + i, timestamp: new Date(NOW).toISOString(), sensorClass: 'reference' as const, provenance: 'measured' as const, source: 't' });
  it('resends only unprocessed items (throttled provisioned table) and uses the documented key schema', async () => {
    const sent: any[] = [];
    const doc = { async send(cmd: any) {
      sent.push(cmd.i.RequestItems.T.map((r: any) => r.PutRequest.Item.PK));
      return sent.length === 1 ? { UnprocessedItems: { T: [cmd.i.RequestItems.T[1]] } } : {};
    } };
    await new DynamoStore(doc, cmds, 'T', async () => {}).putObservations([obs(1), obs(2), obs(3)]);
    expect(sent).toEqual([['STATION#s1', 'STATION#s2', 'STATION#s3'], ['STATION#s2']]);
  });
  it('throws (so the Lambda errors and the alarm fires) if items stay unprocessed', async () => {
    const doc = { async send(cmd: any) { return { UnprocessedItems: { T: cmd.i.RequestItems.T } }; } };
    await expect(new DynamoStore(doc, cmds, 'T', async () => {}).putObservations([obs(1)])).rejects.toThrow(/unprocessed/);
  });
  it('writes TTL on observations (14 d) and decisions (30 d)', async () => {
    const items: any[] = [];
    const doc = { async send(cmd: any) { const i = cmd.i.RequestItems?.T?.map((r: any) => r.PutRequest.Item) ?? [cmd.i.Item]; items.push(...i); return {}; } };
    const s = new DynamoStore(doc, cmds, 'T', async () => {});
    await s.putObservations([obs(1)]);
    await s.putDecision({ groundId: 'G1', at: new Date(NOW).toISOString(), verdict: 'GO', mean: 1, lo: 0, hi: 2, nUsed: 2, tau2: 0, threshold: 60, calibrated: false });
    const nowS = Date.now() / 1000;
    expect(items[0].ttl).toBeGreaterThan(nowS + 13 * 86400); expect(items[0].ttl).toBeLessThan(nowS + 15 * 86400);
    expect(items[1].ttl).toBeGreaterThan(nowS + 29 * 86400); expect(items[1].PK).toBe('GROUND#G1'); expect(items[1].SK).toMatch(/^DEC#/);
  });
});

describe('API contract the frontend depends on', () => {
  const saved = process.env.AWS_LAMBDA_FUNCTION_NAME;
  afterEach(() => { if (saved === undefined) delete process.env.AWS_LAMBDA_FUNCTION_NAME; else process.env.AWS_LAMBDA_FUNCTION_NAME = saved; });
  const call = async (store: MemoryStore, path: string) => {
    const r: any = await makeApi(store, [G], () => NOW)({ rawPath: path, requestContext: { http: { method: 'GET' } } } as any);
    return { status: r.statusCode, body: JSON.parse(r.body) };
  };
  it('/grounds/{id}/evidence has the fields web/src/lib/data.ts loadApiGround reads', async () => {
    const store = new MemoryStore(); await ingest(new OpenAQ('k', fakeFetch(routes())), store, [G], NOW);
    const { status, body } = await call(store, '/grounds/G1/evidence');
    expect(status).toBe(200); expect(Date.parse(body.serverTime)).toBe(NOW); expect(body.observations).toHaveLength(2);
    for (const o of body.observations) for (const k of ['stationId', 'name', 'lat', 'lon', 'value', 'timestamp', 'sensorClass', 'source', 'provenance']) expect(o).toHaveProperty(k);
    expect(body.observations.every((o: any) => o.provenance === 'measured')).toBe(true);
  });
  it('reports where it runs so the UI never calls local emulation "AWS"', async () => {
    const store = new MemoryStore(); await ingest(new OpenAQ('k', fakeFetch(routes())), store, [G], NOW);
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    expect((await call(store, '/health')).body).toMatchObject({ ok: true, runtime: 'local-emulation' });
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'fieldwise-api';
    expect((await call(store, '/health')).body.runtime).toBe('aws-lambda');
    expect((await call(store, '/grounds/G1/evidence')).body.runtime).toBe('aws-lambda');
  });
  it('an empty table yields an empty evidence list (the UI then abstains) rather than invented data', async () => {
    const { body } = await call(new MemoryStore(), '/grounds/G1/evidence');
    expect(body.observations).toEqual([]); expect(body.mode).toBe('none');
  });
});
