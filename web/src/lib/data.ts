import { haversineKm, scenarios } from '@fieldwise/engine';
import type { Ground, GroundMeta, LiveGroundSnapshot, LiveSnapshot, Observation, ReplayDataset } from '@fieldwise/engine';

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '');

export interface GroundData { ground: Ground; observations: Observation[]; nowMs: number; title?: string; story?: string; loadError?: string }

/** The three synthetic stress-test grounds. Every observation here is labelled `simulated`. */
export function simulatedGrounds(): GroundData[] {
  const now = Date.now();
  return scenarios(now).map((s) => ({ ground: s.ground, observations: s.observations, nowMs: now, title: s.title, story: s.story }));
}

/** Fetch a JSON file shipped with the app. Returns null when it does not exist (dataset not built yet) — never invents content. */
export async function fetchJson<T>(url: string): Promise<{ data: T | null; error: string | null }> {
  try {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return { data: null, error: null };
    return { data: (await r.json()) as T, error: null };
  } catch (e) { return { data: null, error: (e as Error).message }; }
}
export const loadReplay = () => fetchJson<ReplayDataset>('/replay-vellore-2025.json');
export const loadLiveSnapshot = () => fetchJson<LiveSnapshot>('/live-snapshot.json');
export const loadChennaiValidation = () => fetchJson<any>('/validation-chennai.json');

/** Live evidence for one ground from the AWS API (DynamoDB-backed), converted to the same shape as a snapshot ground. */
/** Where the API says it is running: 'aws-lambda' on AWS, 'local-emulation' for `npm run demo`. */
export type ApiRuntime = 'aws-lambda' | 'local-emulation' | null;
export async function loadApiGround(ground: GroundMeta): Promise<{ snap: LiveGroundSnapshot; serverTimeMs: number; runtime: ApiRuntime } | { error: string }> {
  if (!API_URL) return { error: 'VITE_API_URL is not set' };
  try {
    const r = await fetch(`${API_URL}/grounds/${encodeURIComponent(ground.id)}/evidence`);
    if (!r.ok) return { error: `API returned HTTP ${r.status}` };
    const j = await r.json();
    const obs = (j.observations ?? []) as Observation[];
    return {
      serverTimeMs: Date.parse(j.serverTime),
      runtime: (j.runtime === 'aws-lambda' || j.runtime === 'local-emulation' ? j.runtime : null) as ApiRuntime,
      snap: {
        ground,
        stations: obs.map((o) => {
          const d = haversineKm(ground.lat, ground.lon, o.lat, o.lon);
          return { stationId: o.stationId, locationId: Number(String(o.stationId).split(':')[1]) || 0, name: o.name ?? o.stationId, lat: o.lat, lon: o.lon, distKm: +d.toFixed(2), tier: d <= 25 ? 'local' as const : 'regional' as const,
            sensorClass: o.sensorClass, provider: o.source, isMobile: false, value: o.value, obsUtc: o.timestamp, problem: null };
        }),
      },
    };
  } catch (e) { return { error: (e as Error).message }; }
}

/** A what-if edit to one station. Any edited observation is relabelled `simulated` — never passed off as measured. */
export interface Mod { value: number | null; extraAge: number; removed: boolean }
export const NO_MOD: Mod = { value: null, extraAge: 0, removed: false };

export function applyMods(obs: Observation[], mods: Record<string, Mod>): Observation[] {
  return obs.flatMap((o) => {
    const m = mods[o.stationId];
    if (!m) return [o];
    if (m.removed) return [];
    const changed = m.value != null || m.extraAge > 0;
    return [{
      ...o,
      value: m.value ?? o.value,
      timestamp: new Date(Date.parse(o.timestamp) - m.extraAge * 60000).toISOString(),
      ...(changed ? { modified: true, provenance: 'simulated' as const } : {}),
    }];
  });
}
export const isMod = (m?: Mod) => !!m && (m.removed || m.value != null || m.extraAge > 0);
