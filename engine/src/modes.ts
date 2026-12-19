import type { Config, Ground, Observation, SensorClass, Verdict } from './types';
import { evaluate } from './decision';
import { haversineKm } from './geo';

/**
 * Helpers for the four data modes. NOTHING here changes the decision maths; it only decides which real observations are
 * allowed to reach the engine and how data are labelled.
 *
 *  - Tiers: only LOCAL stations (≤ 25 km, the same radius the engine uses) are ever evidence. Regional (≤ 100 km) and
 *    distant (≤ 200 km) stations are shown as context and are never passed to the engine, so a Chennai reading can never be
 *    mistaken for a Vellore reading.
 *  - Live gating: "LIVE" is claimed only when a local station's MEASUREMENT time is recent — never because we just fetched.
 *  - Replay: historical observations keep their original timestamps, gaps and outages.
 */
export type Tier = 'local' | 'regional' | 'distant';
export const TIER_LIMITS = { localKm: 25, regionalKm: 100, distantKm: 200 } as const;
export function tierOf(km: number): Tier | null {
  if (!Number.isFinite(km) || km < 0) return null;
  return km <= TIER_LIMITS.localKm ? 'local' : km <= TIER_LIMITS.regionalKm ? 'regional' : km <= TIER_LIMITS.distantKm ? 'distant' : null;
}

export interface GroundMeta { id: string; name: string; lat: number; lon: number; coordsVerified?: boolean; note?: string; role?: string }
export interface LiveStation {
  stationId: string; locationId: number; name: string; lat: number; lon: number; distKm: number; tier: Tier;
  sensorClass: SensorClass; provider: string | null; isMobile: boolean;
  value: number | null; /** original MEASUREMENT time reported by the API */ obsUtc: string | null; problem: string | null;
  /** set when another OpenAQ record at the same coordinates (one physical site) is the one used; this record is then ignored as evidence */
  duplicateOf?: string | null;
}
export interface LiveGroundSnapshot { ground: GroundMeta; stations: LiveStation[] }
export interface LiveSnapshot {
  /** when WE fetched it — never used as a measurement time */
  retrievedAtUtc: string; source: string; grounds: LiveGroundSnapshot[]; apiRequests: number;
  failures: { path: string; status: number; kind: string; message: string }[];
}

const validObs = (s: LiveStation) => s.value != null && s.value >= 0 && s.obsUtc != null && Number.isFinite(Date.parse(s.obsUtc));

/** The ONLY observations the engine may see for a live ground: local, stationary stations with a valid value and timestamp. */
export function localEvidence(g: LiveGroundSnapshot): Observation[] {
  return g.stations.filter((s) => s.tier === 'local' && !s.isMobile && !s.duplicateOf && validObs(s)).map((s) => ({
    stationId: s.stationId, name: s.name, lat: s.lat, lon: s.lon, value: s.value as number, timestamp: new Date(s.obsUtc as string).toISOString(),
    sensorClass: s.sensorClass, provenance: 'measured' as const, source: `openaq:${s.provider ?? 'unknown'}`,
  }));
}

export interface LiveStatus { state: 'live' | 'stale' | 'none'; freshestAgeHours: number | null; freshestStation: string | null; reason: string }
/** Is there actually fresh LOCAL evidence right now? Age is measured from the observation timestamp to `nowMs`. */
export function liveStatus(g: LiveGroundSnapshot, nowMs: number, maxAgeHours = 3): LiveStatus {
  const local = g.stations.filter((s) => s.tier === 'local' && !s.isMobile && !s.duplicateOf && validObs(s));
  if (!local.length) return { state: 'none', freshestAgeHours: null, freshestStation: null, reason: 'No local station has a valid reading.' };
  let best = local[0], bestAge = Infinity;
  for (const s of local) { const a = (nowMs - Date.parse(s.obsUtc as string)) / 3_600_000; if (a < bestAge) { bestAge = a; best = s; } }
  if (bestAge <= maxAgeHours) return { state: 'live', freshestAgeHours: bestAge, freshestStation: best.name, reason: `Freshest local observation is ${bestAge.toFixed(1)} h old (${best.name}).` };
  return { state: 'stale', freshestAgeHours: bestAge, freshestStation: best.name, reason: `Freshest local observation is ${bestAge < 48 ? `${bestAge.toFixed(1)} h` : `${(bestAge / 24).toFixed(0)} days`} old (${best.name}) — older than the ${maxAgeHours} h needed to call data live.` };
}

/** Closest fresh station that is NOT local — for the explanation only; it is never decision evidence. */
export function nearestFreshNonLocal(g: LiveGroundSnapshot, nowMs: number, maxAgeHours = 3): LiveStation | null {
  const c = g.stations.filter((s) => s.tier !== 'local' && validObs(s) && (nowMs - Date.parse(s.obsUtc as string)) / 3_600_000 <= maxAgeHours).sort((a, b) => a.distKm - b.distKm);
  return c[0] ?? null;
}

// ---------------------------------------------------------------- replay

export type ReplayPoint = [tMs: number, value: number, coveragePct: number | null];
export interface ReplaySite {
  key: string; name: string; lat: number; lon: number; sensorClass: SensorClass; provider: string | null;
  locationIds: number[]; sensorIds: number[]; cadenceMin: number | null; mergedFrom: string[];
}
export interface ReplayDataset {
  meta: {
    id: string; title: string; ground: GroundMeta; periodFromUtc: string; periodToUtc: string; generatedAtUtc: string; source: string;
    provenance: 'replay'; qcPolicy: string; qcSummary: Record<string, unknown>; duplicates: unknown[]; download: unknown; notes: string[];
  };
  sites: ReplaySite[];
  series: Record<string, ReplayPoint[]>;
  /** records removed by QC, kept so the timeline can show them as "excluded", not as outages */
  excluded: Record<string, [tMs: number, value: number, reason: string][]>;
}

function lastAtOrBefore(arr: ReplayPoint[], t: number): number {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m][0] <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

/** What a user standing at time `tMs` could have known: the latest real reading at or before `tMs` from each site. Never uses the future. */
export function evidenceAt(ds: ReplayDataset, tMs: number): Observation[] {
  const out: Observation[] = [];
  for (const s of ds.sites) {
    const arr = ds.series[s.key] ?? [];
    const i = lastAtOrBefore(arr, tMs);
    if (i < 0) continue;
    out.push({
      stationId: s.key, name: s.name, lat: s.lat, lon: s.lon, value: arr[i][1], timestamp: new Date(arr[i][0]).toISOString(),
      sensorClass: s.sensorClass, provenance: 'replay', source: `openaq:${s.provider ?? 'unknown'}`, ...(s.cadenceMin != null ? { cadenceMin: s.cadenceMin } : {}),
    });
  }
  return out;
}

export interface TimelineEntry { t: number; verdict: Verdict; nUsed: number }
export function verdictTimeline(ds: ReplayDataset, fromMs: number, toMs: number, stepMs: number, cfg: Config): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  const g: Ground = { id: ds.meta.ground.id, name: ds.meta.ground.name, lat: ds.meta.ground.lat, lon: ds.meta.ground.lon };
  for (let t = fromMs; t <= toMs; t += stepMs) {
    const e = evaluate(g, evidenceAt(ds, t), t, cfg);
    out.push({ t, verdict: e.decision.verdict, nUsed: e.estimate.used.length });
  }
  return out;
}

// ---------------------------------------------------------------- duplicate physical sites

export interface MergeInput { key: string; name: string; lat: number; lon: number; /** higher wins when two records cover the same instant */ priority: number; series: ReplayPoint[] }
export interface MergeDuplicate { kept: string; mergedFrom: string[]; reason: string; overlappingInstants: number; conflictingInstants: number }
/**
 * Two OpenAQ records at (almost) identical coordinates are one physical site (e.g. a legacy provider record and the current one).
 * Series are united by timestamp; where both have the same instant the higher-priority record wins and any value disagreement is counted.
 */
export function mergeDuplicateSites(inputs: MergeInput[], radiusKm = 0.05): { sites: (MergeInput & { mergedFrom: string[] })[]; duplicates: MergeDuplicate[] } {
  const groups: MergeInput[][] = [];
  for (const it of inputs) {
    const g = groups.find((grp) => haversineKm(grp[0].lat, grp[0].lon, it.lat, it.lon) <= radiusKm);
    if (g) g.push(it); else groups.push([it]);
  }
  const sites: (MergeInput & { mergedFrom: string[] })[] = [], duplicates: MergeDuplicate[] = [];
  for (const grp of groups) {
    grp.sort((a, b) => b.priority - a.priority);
    if (grp.length === 1) { sites.push({ ...grp[0], mergedFrom: [] }); continue; }
    const byT = new Map<number, ReplayPoint>(); let overlap = 0, conflict = 0;
    for (const m of grp) for (const p of m.series) {
      const ex = byT.get(p[0]);
      if (!ex) byT.set(p[0], p);
      else { overlap++; if (Math.abs(ex[1] - p[1]) > 1e-9) conflict++; } // existing entry came from a higher-priority record
    }
    const top = grp[0];
    sites.push({ ...top, series: [...byT.values()].sort((a, b) => a[0] - b[0]), mergedFrom: grp.slice(1).map((g) => g.key) });
    duplicates.push({ kept: top.key, mergedFrom: grp.slice(1).map((g) => g.key), reason: `records share coordinates within ${radiusKm * 1000} m (one physical site)`, overlappingInstants: overlap, conflictingInstants: conflict });
  }
  return { sites, duplicates };
}
