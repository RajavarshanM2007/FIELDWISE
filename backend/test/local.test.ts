import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createLocalApiServer } from '../src/local';
import { MemoryStore } from '../src/store';

const NOW = Date.parse('2026-12-01T10:00:00Z');
const G = [{ id: 'T', name: 'Test ground', lat: 13, lon: 80, radiusKm: 25 }];
let server: Server, base: string;
const getJson = async (path: string): Promise<any> => (await fetch(base + path)).json(); // eslint-disable-line @typescript-eslint/no-explicit-any
beforeAll(async () => {
  const store = new MemoryStore();
  const mk = (i: number, v: number) => ({ stationId: `s${i}`, name: `S${i}`, lat: 13 + 0.02 * i, lon: 80, value: v, timestamp: new Date(NOW - 20 * 60000).toISOString(), sensorClass: 'reference' as const, provenance: 'measured' as const, source: 't' });
  await store.putObservations([mk(1, 30), mk(2, 32), mk(3, 28)]);
  for (const i of [1, 2, 3]) await store.linkStation('T', `s${i}`);
  server = createLocalApiServer(store, G, () => NOW);
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('local API emulation (same handler as the Lambda)', () => {
  it('health, grounds and a full decision payload', async () => {
    expect((await getJson(`/health`)).ok).toBe(true);
    expect((await getJson(`/grounds`)).grounds[0].verdict).toBe('GO');
    const d = await getJson(`/grounds/T/decision`);
    expect(d.evaluation.decision.verdict).toBe('GO'); expect(d.flip).toBeTruthy(); expect(d.voi).toBeTruthy(); expect(d.mode).toBe('measured');
  });
  it('threshold override flips the verdict; bad input is rejected; unknown routes/methods handled', async () => {
    expect((await getJson(`/grounds/T/decision?threshold=20`)).evaluation.decision.verdict).toBe('NO-GO');
    expect((await fetch(`${base}/grounds/T/decision?threshold=abc`)).status).toBe(400);
    expect((await fetch(`${base}/grounds/NOPE/decision`)).status).toBe(404);
    expect((await fetch(`${base}/nothing`)).status).toBe(404);
    expect((await fetch(`${base}/health`, { method: 'POST' })).status).toBe(405);
  });
  it('sends CORS headers and answers preflight', async () => {
    expect((await fetch(`${base}/health`)).headers.get('access-control-allow-origin')).toBe('*');
    expect((await fetch(`${base}/health`, { method: 'OPTIONS' })).status).toBe(204);
  });
});
