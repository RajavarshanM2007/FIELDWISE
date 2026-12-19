import { describe, expect, it } from 'vitest';
import { OpenAQ } from '../src/openaq';
import type { Fetcher } from '../src/openaq';
import { D, H, resp } from './fakeApi';

/** Fake /hours endpoint over SYNTHETIC hourly records, with a configurable "too large a query times out (408)" rule. */
const START = Date.UTC(2025, 0, 1);
const rec = (toMs: number) => ({ value: 10 + (toMs / H) % 7, period: { datetimeFrom: { utc: new Date(toMs - H).toISOString() }, datetimeTo: { utc: new Date(toMs).toISOString() } }, parameter: { units: 'µg/m³' }, coverage: { percentCoverage: 100 } });
const allRecs = (days: number) => Array.from({ length: days * 24 }, (_, i) => rec(START + (i + 1) * H));
function hoursServer(opts: { days: number; maxSpanDays?: number; failRange?: [number, number]; log?: string[]; boundaryInclusive?: boolean }): Fetcher {
  const recs = allRecs(opts.days);
  return async (url, init) => {
    expect(init.headers['X-API-Key']).toBeTruthy(); expect(url).not.toContain('secret');
    const u = new URL(url); const q = u.searchParams; opts.log?.push(`${q.get('datetime_from')}→${q.get('datetime_to')}`);
    const from = Date.parse(q.get('datetime_from')!), to = Date.parse(q.get('datetime_to')!);
    if (opts.maxSpanDays && to - from > opts.maxSpanDays * D) return resp(408, { detail: 'Connection timed out: Try to provide more specific query parameters or a smaller time frame.' });
    if (opts.failRange && to > opts.failRange[0] && from < opts.failRange[1]) return resp(500, { detail: 'boom' });
    const lim = +(q.get('limit') ?? 1000), page = +(q.get('page') ?? 1);
    const inRange = recs.filter((r) => { const t = Date.parse(r.period.datetimeTo.utc); return t > from && t <= to; });
    return resp(200, { results: inRange.slice((page - 1) * lim, page * lim) });
  };
}
const client = (f: Fetcher, sleeps: number[] = [], retries = 3) => new OpenAQ('secret-key', f, 0, { sleep: async (ms) => { sleeps.push(ms); }, jitter: () => 0, maxRetries: retries });

describe('HTTP 408 handling', () => {
  it('408 is retried with exponential backoff and then succeeds', async () => {
    let n = 0; const sleeps: number[] = [];
    const f: Fetcher = async () => (++n <= 2 ? resp(408, { detail: 'timed out' }) : resp(200, { results: [] }));
    await expect(client(f, sleeps).hours(1, '2025-01-01T00:00:00Z', '2025-01-02T00:00:00Z')).resolves.toMatchObject({ records: [] });
    expect(sleeps).toEqual([1000, 2000]); expect(n).toBe(3);
  });
  it('a persistent 408 becomes a typed timeout error after the retries and is logged without the key', async () => {
    const api = client(async () => resp(408, { detail: 'timed out' }), [], 2);
    await expect(api.hours(1, '2025-01-01T00:00:00Z', '2025-02-01T00:00:00Z')).rejects.toMatchObject({ kind: 'timeout', status: 408 });
    expect(api.retries).toBe(2); expect(api.failures).toHaveLength(1);
    expect(api.failures[0]).toMatchObject({ status: 408, kind: 'timeout', path: '/sensors/1/hours' });
    expect(JSON.stringify(api.failures)).not.toContain('secret');
  });
});

describe('chunked historical download', () => {
  it('splits a long range into windows, loses nothing at chunk boundaries and duplicates nothing', async () => {
    const log: string[] = [];
    const api = client(hoursServer({ days: 100, log }));
    const r = await api.hoursChunked(5, START, START + 100 * D, { chunkDays: 30 });
    expect(r.chunks.length).toBe(4); expect(r.failedChunks).toBe(0);
    const times = r.records.map((x) => Date.parse(x.periodToUtc!)).sort((a, b) => a - b);
    expect(times).toHaveLength(100 * 24); expect(new Set(times).size).toBe(100 * 24); // exactly one per hour: no gap, no duplicate
    expect(times[0]).toBe(START + H); expect(times[times.length - 1]).toBe(START + 100 * D);
  });
  it('a 295-day request that the server rejects with 408 is recovered by splitting (the real-world failure)', async () => {
    const api = client(hoursServer({ days: 295, maxSpanDays: 40 }), [], 1);
    const r = await api.hoursChunked(5, START, START + 295 * D, { chunkDays: 295 }); // deliberately one huge chunk
    expect(r.failedChunks).toBe(0); expect(r.chunks.some((c) => c.splitFrom)).toBe(true);
    expect(new Set(r.records.map((x) => x.periodToUtc)).size).toBe(295 * 24);
  });
  it('one chunk that cannot be downloaded is LOGGED and the other chunks are KEPT (partial success preserved)', async () => {
    const bad: [number, number] = [START + 35 * D, START + 55 * D];
    const api = client(hoursServer({ days: 90, failRange: bad }), [], 0);
    const r = await api.hoursChunked(5, START, START + 90 * D, { chunkDays: 30, minChunkMs: 40 * D }); // too small to split further
    expect(r.failedChunks).toBeGreaterThan(0);
    expect(r.chunks.filter((c) => c.error).every((c) => /boom|OpenAQ 500/.test(c.error!))).toBe(true);
    expect(r.records.length).toBeGreaterThan(30 * 24); // the first chunk (and the last) still arrived
    const hours = new Set(r.records.map((x) => Date.parse(x.periodToUtc!)));
    expect(hours.has(START + 10 * D)).toBe(true); expect(hours.has(START + 45 * D)).toBe(false);
    expect(api.failures.length).toBeGreaterThan(0);
  });
  it('pagination inside a chunk is preserved', async () => {
    const r = await client(hoursServer({ days: 5 })).hoursChunked(5, START, START + 5 * D, { chunkDays: 30, pageSize: 50 });
    expect(r.records).toHaveLength(5 * 24); expect(r.chunks[0].pages).toBe(3);
  });
  it('UTC boundaries are sent as ISO-8601 UTC instants', async () => {
    const log: string[] = []; await client(hoursServer({ days: 3, log })).hoursChunked(5, START, START + 3 * D);
    for (const l of log) for (const t of l.split('→')) expect(t).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});
