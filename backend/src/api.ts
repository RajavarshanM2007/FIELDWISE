import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { DEFAULT_CONFIG, evaluate } from '@fieldwise/engine';
import type { Config } from '@fieldwise/engine';
import { decisionPayload, evidenceFor } from './service';
import type { GroundConfig } from './service';
import type { Store } from './store';
import { log, runtimeName } from './log';

const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const res = (statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 => ({ statusCode, headers, body: JSON.stringify(body) });

/** Parse optional ?threshold=&maxAgeMin= overrides, rejecting nonsense instead of passing it to the engine. */
export function parseOverrides(q: Record<string, string | undefined> | undefined): Partial<Config> | { error: string } {
  const out: Partial<Config> = {};
  const num = (k: string, lo: number, hi: number) => {
    if (q?.[k] == null) return undefined;
    const n = Number(q[k]);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${k} must be a number between ${lo} and ${hi}`);
    return n;
  };
  try {
    const t = num('threshold', 1, 500); if (t != null) out.threshold = t;
    const a = num('maxAgeMin', 10, 2880); if (a != null) out.maxAgeMin = a;
    const d = num('maxDistanceKm', 1, 100); if (d != null) out.maxDistanceKm = d;
  } catch (e) { return { error: (e as Error).message }; }
  return out;
}

export function makeApi(store: Store, grounds: GroundConfig[], now: () => number = Date.now) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    try {
      const path = event.rawPath.replace(/\/+$/, '') || '/';
      if (event.requestContext.http.method !== 'GET') return res(405, { error: 'method_not_allowed' });
      if (path === '/health') return res(200, { ok: true, runtime: runtimeName() });
      if (path === '/grounds') {
        const list = [];
        for (const g of grounds) {
          const obs = await evidenceFor(store, g, now());
          const e = evaluate(g, obs, now(), DEFAULT_CONFIG);
          list.push({ ...g, verdict: e.decision.verdict, observations: obs.length, used: e.estimate.used.length });
        }
        return res(200, { grounds: list });
      }
      const m = path.match(/^\/grounds\/([^/]+)\/(evidence|decision)$/);
      if (m) {
        const g = grounds.find((x) => x.id === decodeURIComponent(m[1]));
        if (!g) return res(404, { error: 'unknown_ground' });
        const o = parseOverrides(event.queryStringParameters);
        if ('error' in o) return res(400, { error: 'bad_request', detail: o.error });
        const p = await decisionPayload(store, g, now(), o);
        if (m[2] === 'evidence') return res(200, { ground: p.ground, serverTime: p.serverTime, runtime: runtimeName(), mode: p.mode, config: p.config, observations: p.observations });
        return res(200, { ...p, runtime: runtimeName() });
      }
      return res(404, { error: 'not_found' });
    } catch (e) {
      log('error', 'api_error', { path: event.rawPath, error: (e as Error).message, stack: (e as Error).stack }); // details to CloudWatch, generic message to the client
      return res(500, { error: 'internal_error' });
    }
  };
}
