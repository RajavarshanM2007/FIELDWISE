import { expect } from 'vitest';
import { haversineKm } from '@fieldwise/engine';
import { OpenAQ } from '../src/openaq';
import type { Fetcher } from '../src/openaq';
import type { DiscoveryConfig } from '../src/discovery';

/**
 * SYNTHETIC TEST DOUBLE of the OpenAQ API. In-memory only; tests that use it must write to temp directories, never data/.
 */
export const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
export const H = 3_600_000, D = 86_400_000;
export const G = { id: 'A', name: 'Ground A', lat: 12.9692, lon: 79.1559 };
export const iso = (ms: number) => new Date(ms).toISOString();
export const noSleep = { sleep: async () => {}, maxRetries: 3, jitter: () => 0 };

export interface LocFx { id: number; name: string; lat: number | null; lon: number | null; pm25?: boolean; isMonitor?: boolean | null; isMobile?: boolean; provider?: string | null; others?: string[]; first?: string; last?: string }
export interface Db {
  locs: LocFx[]; latest: Record<number, any[] | 'fail'>; sensor: Record<number, { first: string; last: string } | undefined>;
  hours: Record<number, any[]>; raw?: Record<number, string[]>; status?: Record<string, number>; log: string[];
}
export const sid = (locId: number) => locId * 10;
export const rawLoc = (l: LocFx) => ({
  id: l.id, name: l.name, coordinates: l.lat == null ? null : { latitude: l.lat, longitude: l.lon }, isMonitor: l.isMonitor === undefined ? true : l.isMonitor, isMobile: l.isMobile ?? false,
  provider: l.provider === null ? undefined : { name: l.provider ?? 'TestProvider' }, owner: { name: 'TestOwner' }, instruments: [{ name: 'TestInstrument' }],
  sensors: [...(l.pm25 === false ? [] : [{ id: sid(l.id), name: 'pm25 µg/m³', parameter: { id: 2, name: 'pm25', units: 'µg/m³' } }]), ...(l.others ?? ['no2']).map((p, i) => ({ id: sid(l.id) + 1 + i, name: p, parameter: { id: 9, name: p, units: 'ppm' } }))],
  datetimeFirst: l.first ? { utc: l.first } : undefined, datetimeLast: l.last ? { utc: l.last } : undefined,
});
export const hourRec = (toMs: number, value: number) => ({ value, period: { datetimeFrom: { utc: iso(toMs - H) }, datetimeTo: { utc: iso(toMs) } }, parameter: { units: 'µg/m³' }, coverage: { percentCoverage: 100, expectedCount: 60, observedCount: 60 } });
export const series = (fromMs: number, toMs: number, f: (i: number) => number) => { const r: any[] = []; for (let t = fromMs + H, i = 0; t <= toMs; t += H, i++) r.push(hourRec(t, f(i))); return r; };
export const resp = (status: number, body: any = {}, headers: Record<string, string> = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null }, json: async () => body });

export function server(db: Db): Fetcher {
  return async (url, init) => {
    expect(init.headers['X-API-Key']).toBeTruthy(); // the key travels only in the header
    expect(url).not.toContain('k3y'); // ...and never in the URL
    const u = new URL(url); const path = u.pathname.replace('/v3', ''); const q = u.searchParams;
    db.log.push(path);
    const forced = db.status?.[path]; if (forced) return resp(forced, { detail: 'forced failure' });
    const results = (arr: any[]) => { const limit = +(q.get('limit') ?? 100), page = +(q.get('page') ?? 1); return resp(200, { results: arr.slice((page - 1) * limit, page * limit) }); };
    if (path === '/locations') {
      const bb = q.get('bbox');
      if (bb) { const [x0, y0, x1, y1] = bb.split(',').map(Number); return results(db.locs.filter((l) => l.lat != null && (l.lon as number) >= x0 && (l.lon as number) <= x1 && l.lat >= y0 && l.lat <= y1 && l.pm25 !== false).map(rawLoc)); }
      const c = q.get('coordinates'); if (!c) return results(db.locs.slice(0, 1).map(rawLoc));
      const [la, lo] = c.split(',').map(Number); const rad = +(q.get('radius') ?? 0) / 1000;
      return results(db.locs.filter((l) => l.lat != null && haversineKm(la, lo, l.lat, l.lon as number) <= rad).map(rawLoc));
    }
    let m = path.match(/^\/locations\/(\d+)$/); if (m) { const l = db.locs.find((x) => x.id === +m![1]); return l ? resp(200, { results: [rawLoc(l)] }) : resp(404, { detail: 'not found' }); }
    m = path.match(/^\/locations\/(\d+)\/latest$/); if (m) { const r = db.latest[+m[1]]; return r === 'fail' ? resp(500) : resp(200, { results: r ?? [] }); }
    m = path.match(/^\/sensors\/(\d+)$/); if (m) { const s = db.sensor[+m[1]]; return resp(200, { results: s ? [{ datetimeFirst: { utc: s.first }, datetimeLast: { utc: s.last } }] : [] }); }
    m = path.match(/^\/sensors\/(\d+)\/hours$/); if (m) { const from = Date.parse(q.get('datetime_from')!), to = Date.parse(q.get('datetime_to')!); return results((db.hours[+m[1]] ?? []).filter((r) => { const t = Date.parse(r.period.datetimeTo.utc); return !Number.isFinite(t) || (t > from && t <= to); })); }
    m = path.match(/^\/sensors\/(\d+)\/measurements$/); if (m) return results((db.raw?.[+m[1]] ?? []).map((t) => ({ value: 10, period: { datetimeTo: { utc: t } } })));
    return resp(404);
  };
}
export const emptyDb = (): Db => ({ locs: [], latest: {}, sensor: {}, hours: {}, log: [] });
export const cfg = (over: Partial<DiscoveryConfig> = {}): DiscoveryConfig => ({ grounds: [G], radiiKm: [1, 5, 10, 25], extraLocationIds: [], historyDays: 30, maxExpandedWindows: 1, nowMs: NOW, ...over });
export const api = (db: Db) => new OpenAQ('k3y-secret', server(db), 0, noSleep);
// ~km offsets from the ground (0.009° lat ≈ 1 km)
export const at = (km: number, brgKm = 0) => ({ lat: G.lat + km * 0.009, lon: G.lon + brgKm * 0.0092 });

/** `n` sites 2 km apart, all with hourly data for the whole recent window */
export function suitableDb(n = 4, days = 30): Db {
  const db = emptyDb();
  for (let i = 0; i < n; i++) {
    const id = 1000 + i, p = at(2 + i * 2, i);
    db.locs.push({ id, name: `Site ${i}`, ...p, isMonitor: i % 2 === 0, first: iso(NOW - 400 * D), last: iso(NOW - H) });
    db.latest[id] = [{ sensorsId: sid(id), value: 40 + i, datetime: { utc: iso(NOW - H), local: iso(NOW - H) } }];
    db.sensor[sid(id)] = { first: iso(NOW - 400 * D), last: iso(NOW - H) };
    db.hours[sid(id)] = series(NOW - days * D, NOW, (k) => 40 + i * 3 + Math.sin(k / 12) * 10);
    db.raw = { ...(db.raw ?? {}), [sid(id)]: Array.from({ length: 24 }, (_, k) => iso(NOW - k * 15 * 60000)) };
  }
  return db;
}

