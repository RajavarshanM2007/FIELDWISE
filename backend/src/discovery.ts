import { estimateCadenceMin, haversineKm } from '@fieldwise/engine';
import type { Observation } from '@fieldwise/engine';
import { OpenAQError } from './openaq';
import type { ChunkLog, FailedRequest, HourlyRecord, LocationInfo, OpenAQ } from './openaq';
import { QC_POLICIES, applyQc } from './qc';
import type { QcCounts, QcPolicy } from './qc';

/**
 * Automated OpenAQ discovery: find stations around each ground, identify PM2.5 sensors from metadata, read each
 * sensor's real latest observation (original timestamp), download hourly history, and decide honestly whether the
 * leave-one-station-out backtest can run on REAL data.
 *
 * Rules this module enforces:
 *  - Only API responses are used. Nothing is synthesised. Every observation produced here is provenance 'replay'.
 *  - Observation time is the time the API says the measurement covers, never the time we fetched it.
 *  - A missing/invalid latest value is "no reading" — never zero.
 *  - Instrument class comes from OpenAQ's own `isMonitor` metadata; if absent it is 'unknown'.
 *  - Partial failures are collected in `errors`; they never discard data already gathered.
 */

export interface GroundPoint { id: string; name: string; lat: number; lon: number }
export interface Thresholds {
  liveHours: number; recentHours: number; weekHours: number; monthHours: number;
  /** a sensor with fewer usable hourly records than this is not counted as a site (1 or 9 records is not evidence of a station) */
  minHoursPerSite: number;
  /** two sensors closer than this are ONE site (a co-located twin is not independent evidence) */
  siteClusterKm: number;
  gapHours: number;
  suitable: { sites: number; alignedHours: number; trainAligned: number; testAligned: number };
  partial: { sites: number; alignedHours: number; testAligned: number };
}
export const DEFAULT_THRESHOLDS: Thresholds = {
  liveHours: 3, recentHours: 24, weekHours: 168, monthHours: 720, minHoursPerSite: 48, siteClusterKm: 0.5, gapHours: 3,
  suitable: { sites: 3, alignedHours: 168, trainAligned: 72, testAligned: 48 },
  partial: { sites: 3, alignedHours: 48, testAligned: 12 },
};

export interface DiscoveryConfig {
  grounds: GroundPoint[]; radiiKm: number[]; extraLocationIds: number[];
  historyDays: number; maxExpandedWindows: number; nowMs: number;
  thresholds?: Thresholds; pageSize?: number;
  /** quality-control policy applied to hourly data before it becomes engine evidence (default 'standard') */
  qcPolicy?: QcPolicy['id']; chunkDays?: number;
}
export interface Cache { get(key: string, ttlMs: number): Promise<any | undefined>; set(key: string, value: unknown): Promise<void> }

export type SensorStatus = 'live' | 'recent' | 'last-7d' | 'last-30d' | 'dormant' | 'no-readings';
export interface LatestInfo { value: number | null; units: string; obsUtc: string | null; obsIst: string | null; ageHours: number | null; problem: string | null; retrievedAtUtc: string }
export interface GapInfo { fromUtc: string; toUtc: string; hours: number }
export interface SensorWindow {
  label: string; fromUtc: string; toUtc: string; records: number; uniqueHours: number; completeness: number | null;
  firstUtc: string | null; lastUtc: string | null; medianGapMin: number | null; gapCount: number; longestGapHours: number; gaps: GapInfo[];
  duplicatesDropped: number; conflictingDuplicates: number; invalidTimestamps: number; invalidValues: number; unitMismatch: boolean;
  truncated: boolean; pages: number; fetchError: string | null; skipped: string | null;
  /** per-policy accounting of structurally valid records: retained / flagged / excluded */
  qc: QcCounts | null; chunks: ChunkLog[]; failedChunks: number;
}
export interface SensorRecord {
  key: string; locationId: number; locationName: string; sensorId: number | null; parameter: string; units: string;
  lat: number | null; lon: number | null; provider: string | null; owner: string | null; country: string | null; timezone: string | null;
  isMonitor: boolean | null; isMobile: boolean | null; instruments: string[]; instrumentClass: 'reference' | 'low-cost' | 'unknown'; classBasis: string;
  otherSensors: { parameter: string; sensorId: number; units: string }[];
  distancesKm: Record<string, number | null>; nearestGroundId: string | null; nearestKm: number | null; foundWithinKm: Record<string, number | null>;
  explicitlyInspected: boolean; inRange: boolean;
  datetimeFirstUtc: string | null; datetimeLastUtc: string | null;
  latest: LatestInfo | null; has24h: boolean; has7d: boolean; has30d: boolean; status: SensorStatus;
  nativeCadenceMin: number | null; windows: SensorWindow[];
  validationEligible: boolean; ineligibleReason: string | null; notes: string[];
}
export interface SiteAssessment {
  /** sensors with data that were too sparse to count as a site */ sparseSensors: number;
  sensorsConsidered: number; distinctSites: number; alignedHours3: number; alignedHours2: number; spanDays: number;
  trainAligned: number; testAligned: number; classification: 'suitable' | 'partial' | 'insufficient'; reasons: string[];
}
export interface OverlapPair { a: string; b: string; overlappingHours: number; medianAbsDiff: number | null; conflictHours: number }
export interface WindowResult { label: 'recent' | 'historical-overlap'; fromUtc: string; toUtc: string; assessment: SiteAssessment; overlap: OverlapPair[]; observationCount: number }
export interface ObservationRow {
  window: string; stationKey: string; locationId: number; sensorId: number; parameter: 'pm25'; value: number; units: string;
  periodFromUtc: string | null; periodToUtc: string; obsTimeUtc: string; obsTimeIst: string; aggregation: 'hourly'; percentCoverage: number | null; provenance: 'replay';
}
export interface CoverageByGround { groundId: string; name: string; locationsByRadius: Record<string, number>; pm25SensorsByRadius: Record<string, number>; nearestPm25: { key: string; name: string; km: number } | null; nearestReporting24h: { key: string; name: string; km: number } | null }
export interface DiscoveryError { step: string; target: string; kind: string; message: string }

export interface DiscoveryResult {
  generatedAtUtc: string; config: { grounds: GroundPoint[]; radiiKm: number[]; extraLocationIds: number[]; historyDays: number; thresholds: Thresholds };
  locationsDiscovered: number; locationsWithoutPm25: { id: number; name: string; parameters: string[] }[]; locationsSkippedNoCoordinates: { id: number; name: string }[];
  sensors: SensorRecord[]; coverage: CoverageByGround[];
  windows: WindowResult[]; selectedWindow: WindowResult | null; selectedObservations: Observation[]; allObservationRows: ObservationRow[];
  errors: DiscoveryError[]; apiRequests: number; apiRetries: number; apiFailures: FailedRequest[]; summary: DiscoverySummary;
  /** raw (pre-QC) hourly records per sensor key, so alternative QC policies can be compared; not written to the JSON report */
  rawHourly: Record<string, HourlyRecord[]>;
}
export interface DiscoverySummary {
  locations: number; pm25Sensors: number; referenceSensors: number; lowCostSensors: number; unknownClassSensors: number;
  live: number; recent24h: number; reporting7d: number; reporting30d: number; stale: number; noReadings: number; eligibleForValidation: number;
}

const GOOD_UNITS = new Set(['µg/m³', 'μg/m³', 'ug/m3']);
export const unitsOk = (u: string | null | undefined) => !!u && GOOD_UNITS.has(u.trim().toLowerCase().replace('µ', 'µ'));
const HOUR = 3_600_000, DAY = 86_400_000;
const istFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export function toIst(ms: number): string {
  const p = Object.fromEntries(istFmt.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} IST`;
}
const iso = (ms: number) => new Date(ms).toISOString();
const parseMs = (s: string | null | undefined): number | null => { if (!s) return null; const t = Date.parse(s); return Number.isFinite(t) ? t : null; };

export async function cached<T>(cache: Cache | undefined, key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  if (cache) { const hit = await cache.get(key, ttlMs); if (hit !== undefined) return hit as T; }
  const v = await fn();
  if (cache) await cache.set(key, v);
  return v;
}

export function sensorStatus(ageHours: number | null, th: Thresholds): SensorStatus {
  if (ageHours == null) return 'no-readings';
  if (ageHours <= th.liveHours) return 'live';
  if (ageHours <= th.recentHours) return 'recent';
  if (ageHours <= th.weekHours) return 'last-7d';
  if (ageHours <= th.monthHours) return 'last-30d';
  return 'dormant';
}

/** Greedy clustering: sensors within `clusterKm` of a cluster's first member share a site. */
export function clusterSites(items: { key: string; lat: number; lon: number }[], clusterKm: number): Map<string, string> {
  const centres: { id: string; lat: number; lon: number }[] = [];
  const out = new Map<string, string>();
  for (const it of items) {
    const c = centres.find((x) => haversineKm(x.lat, x.lon, it.lat, it.lon) <= clusterKm);
    if (c) out.set(it.key, c.id);
    else { centres.push({ id: it.key, lat: it.lat, lon: it.lon }); out.set(it.key, it.key); }
  }
  return out;
}

/**
 * Can the time-aligned leave-one-station-out backtest run on this data?
 * The engine needs >= 2 OTHER sites reporting at the same hour as the held-out one, so what matters is the number of
 * hours in which >= 3 DISTINCT SITES have data ("aligned hours"), and whether both the training and the test part of a
 * temporal split contain enough of them.
 */
export function assessSuitability(sensors: { key: string; lat: number; lon: number; timesMs: number[] }[], th: Thresholds = DEFAULT_THRESHOLDS): SiteAssessment {
  const withData = sensors.filter((s) => s.timesMs.length >= th.minHoursPerSite);
  const sparseSensors = sensors.filter((s) => s.timesMs.length > 0 && s.timesMs.length < th.minHoursPerSite).length;
  const site = clusterSites(withData, th.siteClusterKm);
  const bySite = new Map<string, Set<number>>();
  for (const s of withData) {
    const sid = site.get(s.key) as string;
    if (!bySite.has(sid)) bySite.set(sid, new Set());
    for (const t of s.timesMs) bySite.get(sid)!.add(Math.round(t / HOUR));
  }
  const perHour = new Map<number, number>();
  for (const set of bySite.values()) for (const h of set) perHour.set(h, (perHour.get(h) ?? 0) + 1);
  const hours3 = [...perHour.entries()].filter(([, n]) => n >= 3).map(([h]) => h).sort((a, b) => a - b);
  const alignedHours2 = [...perHour.values()].filter((n) => n >= 2).length;
  const first = hours3[0], last = hours3[hours3.length - 1];
  const split = hours3.length ? first + 0.7 * (last - first) : 0;
  const trainAligned = hours3.filter((h) => h <= split).length, testAligned = hours3.length - trainAligned;
  const spanDays = hours3.length ? (last - first) / 24 : 0;
  const distinctSites = bySite.size;
  const reasons: string[] = [];
  const S = th.suitable, P = th.partial;

  let classification: SiteAssessment['classification'];
  if (distinctSites >= S.sites && hours3.length >= S.alignedHours && trainAligned >= S.trainAligned && testAligned >= S.testAligned) classification = 'suitable';
  else if (distinctSites >= P.sites && hours3.length >= P.alignedHours && testAligned >= P.testAligned) classification = 'partial';
  else classification = 'insufficient';

  if (distinctSites < S.sites) reasons.push(`Only ${distinctSites} geographically distinct site(s) have data; at least ${S.sites} are needed so each held-out site has 2 neighbours.`);
  if (distinctSites >= S.sites || distinctSites >= 1) {
    if (hours3.length < S.alignedHours) reasons.push(`Only ${hours3.length} hour(s) in which ≥3 distinct sites report simultaneously; ${S.alignedHours} (7 days) are needed for a full validation (${P.alignedHours} for a partial one).`);
    if (hours3.length && trainAligned < S.trainAligned) reasons.push(`Training part of the temporal split has ${trainAligned} aligned hours (< ${S.trainAligned}).`);
    if (hours3.length && testAligned < S.testAligned) reasons.push(`Held-out test part has ${testAligned} aligned hours (< ${S.testAligned}).`);
  }
  if (sparseSensors) reasons.push(`${sparseSensors} sensor(s) have fewer than ${th.minHoursPerSite} usable hourly records and are not counted as sites.`);
  if (classification === 'suitable') reasons.push(`${distinctSites} distinct sites, ${hours3.length} aligned hours over ${spanDays.toFixed(1)} days; train ${trainAligned} / test ${testAligned}.`);
  if (classification === 'partial') reasons.unshift('Enough for an exploratory backtest with wide uncertainty, not for confident claims.');
  return { sparseSensors, sensorsConsidered: withData.length, distinctSites, alignedHours3: hours3.length, alignedHours2, spanDays, trainAligned, testAligned, classification, reasons };
}

/** Best `windowMs`-long window (ending at some sensor's last date) covering ≥ `minCover` of the window for the most sensors. */
export function bestOverlapWindow(intervals: { key: string; fromMs: number; toMs: number }[], windowMs: number, nowMs: number, minCover = 0.8): { fromMs: number; toMs: number; keys: string[] } | null {
  const ends = [...new Set(intervals.map((i) => Math.min(i.toMs, nowMs)))].sort((a, b) => b - a);
  let best: { fromMs: number; toMs: number; keys: string[] } | null = null;
  for (const e of ends) {
    const s = e - windowMs;
    const keys = intervals.filter((i) => Math.min(i.toMs, e) - Math.max(i.fromMs, s) >= minCover * windowMs).map((i) => i.key);
    if (!best || keys.length > best.keys.length) best = { fromMs: s, toMs: e, keys }; // ends sorted newest-first => ties keep the most recent
  }
  return best;
}

export function overlapStats(series: { key: string; byHour: Map<number, number> }[], maxPairs = 40): OverlapPair[] {
  const out: OverlapPair[] = [];
  for (let i = 0; i < series.length; i++) for (let j = i + 1; j < series.length; j++) {
    const diffs: number[] = []; let conflicts = 0;
    for (const [h, a] of series[i].byHour) {
      const b = series[j].byHour.get(h);
      if (b == null) continue;
      diffs.push(Math.abs(a - b));
      if (Math.abs(a - b) >= 20 && Math.max(a, b) / Math.max(1e-9, Math.min(a, b)) >= 2) conflicts++;
    }
    if (diffs.length) { diffs.sort((x, y) => x - y); out.push({ a: series[i].key, b: series[j].key, overlappingHours: diffs.length, medianAbsDiff: diffs[Math.floor(diffs.length / 2)], conflictHours: conflicts }); }
  }
  return out.sort((a, b) => b.overlappingHours - a.overlappingHours).slice(0, maxPairs);
}

interface CleanSeries { points: { ms: number; value: number; rec: HourlyRecord }[]; w: Omit<SensorWindow, 'label' | 'fromUtc' | 'toUtc' | 'records' | 'uniqueHours' | 'completeness' | 'fetchError' | 'skipped' | 'truncated' | 'pages' | 'qc' | 'chunks' | 'failedChunks'> & { units: string | null } }
/** Validate, de-duplicate and gap-analyse raw hourly records. Nothing is dropped silently: every drop is counted. */
export function cleanHourly(records: HourlyRecord[], nowMs: number, gapHours: number): CleanSeries {
  let invalidTimestamps = 0, invalidValues = 0, duplicatesDropped = 0, conflictingDuplicates = 0;
  const seen = new Map<number, number>();
  const points: CleanSeries['points'] = [];
  let units: string | null = null;
  for (const r of records) {
    const t = parseMs(r.periodToUtc);
    if (t == null || t > nowMs + 5 * 60_000) { invalidTimestamps++; continue; }
    if (!Number.isFinite(r.value) || r.value < 0 || r.value > 2000) { invalidValues++; continue; }
    if (r.units && !units) units = r.units;
    const prev = seen.get(t);
    if (prev != null) { if (prev === r.value) duplicatesDropped++; else conflictingDuplicates++; continue; } // first record wins; both outcomes are counted
    seen.set(t, r.value);
    points.push({ ms: t, value: r.value, rec: r });
  }
  points.sort((a, b) => a.ms - b.ms);
  const gaps: GapInfo[] = [];
  let longest = 0, gapCount = 0;
  for (let i = 1; i < points.length; i++) {
    const g = (points[i].ms - points[i - 1].ms) / HOUR;
    if (g > gapHours) { gapCount++; longest = Math.max(longest, g); if (gaps.length < 10) gaps.push({ fromUtc: iso(points[i - 1].ms), toUtc: iso(points[i].ms), hours: +g.toFixed(1) }); }
  }
  const unitBad = !!units && !unitsOk(units);
  return {
    points,
    w: {
      firstUtc: points.length ? iso(points[0].ms) : null, lastUtc: points.length ? iso(points[points.length - 1].ms) : null,
      medianGapMin: estimateCadenceMin(points.map((p) => iso(p.ms))) ?? null, gapCount, longestGapHours: +longest.toFixed(1), gaps,
      duplicatesDropped, conflictingDuplicates, invalidTimestamps, invalidValues, unitMismatch: unitBad, units,
    },
  };
}

const errOf = (step: string, target: string, e: unknown): DiscoveryError => ({ step, target, kind: e instanceof OpenAQError ? e.kind : 'error', message: (e as Error).message });

export async function runDiscovery(api: OpenAQ, cfg: DiscoveryConfig, cache?: Cache, log: (m: string) => void = () => {}): Promise<DiscoveryResult> {
  const th = cfg.thresholds ?? DEFAULT_THRESHOLDS;
  const now = cfg.nowMs;
  const errors: DiscoveryError[] = [];
  const locs = new Map<number, LocationInfo>();
  const foundWithin = new Map<number, Record<string, number>>(); // locationId -> groundId -> smallest radius that returned it
  const explicit = new Set(cfg.extraLocationIds);
  const locCountByRadius = new Map<string, number>();

  // ---- 3. progressive station discovery around each ground ----
  for (const g of cfg.grounds) {
    for (const r of [...cfg.radiiKm].sort((a, b) => a - b)) {
      try {
        const list = await cached(cache, `loc:${g.lat},${g.lon}:${r}`, DAY, () => api.locationsNear(g.lat, g.lon, r, cfg.pageSize ?? 1000));
        locCountByRadius.set(`${g.id}:${r}`, list.length);
        for (const l of list) {
          if (!locs.has(l.id)) locs.set(l.id, l);
          const m = foundWithin.get(l.id) ?? {};
          if (m[g.id] == null || r < m[g.id]) m[g.id] = r;
          foundWithin.set(l.id, m);
        }
        log(`  ${g.id} within ${r} km: ${list.length} location(s)`);
      } catch (e) { errors.push(errOf('locationsNear', `${g.id}@${r}km`, e)); log(`  ${g.id} within ${r} km: FAILED (${(e as Error).message})`); }
    }
  }
  for (const id of explicit) {
    try {
      const l = await cached(cache, `locmeta:${id}`, DAY, () => api.location(id));
      if (l) { locs.set(id, l); } else errors.push({ step: 'location', target: String(id), kind: 'not_found', message: 'no metadata returned' });
    } catch (e) { errors.push(errOf('location', String(id), e)); }
  }

  // ---- 4. sensors per location, distances, classification ----
  const sensors: SensorRecord[] = [];
  const noPm25: DiscoveryResult['locationsWithoutPm25'] = [];
  const noCoords: DiscoveryResult['locationsSkippedNoCoordinates'] = [];
  for (const l of locs.values()) {
    const pm = l.sensors.filter((s) => s.parameter === 'pm25');
    if (l.lat == null || l.lon == null) noCoords.push({ id: l.id, name: l.name });
    if (!pm.length) { noPm25.push({ id: l.id, name: l.name, parameters: [...new Set(l.sensors.map((s) => s.parameter))] }); continue; }
    const dist: Record<string, number | null> = {};
    for (const g of cfg.grounds) dist[g.id] = l.lat != null && l.lon != null ? haversineKm(g.lat, g.lon, l.lat, l.lon) : null;
    const known = Object.entries(dist).filter(([, d]) => d != null) as [string, number][];
    known.sort((a, b) => a[1] - b[1]);
    const cls: SensorRecord['instrumentClass'] = l.isMonitor === true ? 'reference' : l.isMonitor === false ? 'low-cost' : 'unknown';
    for (const s of pm) {
      const notes: string[] = [];
      if (l.lat == null) notes.push('missing station coordinates');
      if (l.provider == null) notes.push('provider not given');
      if (l.isMonitor == null) notes.push('OpenAQ does not state whether this is a reference monitor');
      const key = pm.length > 1 ? `openaq:${l.id}:${s.id}` : `openaq:${l.id}`;
      sensors.push({
        key, locationId: l.id, locationName: l.name, sensorId: s.id, parameter: 'pm25', units: s.units, lat: l.lat, lon: l.lon,
        provider: l.provider, owner: l.owner, country: l.country, timezone: l.timezone, isMonitor: l.isMonitor, isMobile: l.isMobile,
        instruments: l.instruments, instrumentClass: cls,
        classBasis: l.isMonitor === true ? "OpenAQ isMonitor=true (reference-grade per OpenAQ)" : l.isMonitor === false ? 'OpenAQ isMonitor=false (not a reference monitor per OpenAQ; low-cost/other)' : 'no isMonitor metadata — class unknown',
        otherSensors: l.sensors.filter((x) => x.parameter !== 'pm25').map((x) => ({ parameter: x.parameter, sensorId: x.id, units: x.units })),
        distancesKm: dist, nearestGroundId: known[0]?.[0] ?? null, nearestKm: known[0]?.[1] ?? null, foundWithinKm: Object.fromEntries(cfg.grounds.map((g) => [g.id, foundWithin.get(l.id)?.[g.id] ?? null])),
        explicitlyInspected: explicit.has(l.id), inRange: known.some(([, d]) => d <= 25.5) || explicit.has(l.id),
        datetimeFirstUtc: l.datetimeFirstUtc, datetimeLastUtc: l.datetimeLastUtc,
        latest: null, has24h: false, has7d: false, has30d: false, status: 'no-readings', nativeCadenceMin: null, windows: [],
        validationEligible: false, ineligibleReason: null, notes,
      });
    }
  }
  log(`  ${locs.size} location(s), ${sensors.length} PM2.5 sensor(s)`);

  // ---- 5. latest observation per PM2.5 sensor (never cached: freshness is the point) ----
  const byLoc = new Map<number, SensorRecord[]>();
  for (const s of sensors) byLoc.set(s.locationId, [...(byLoc.get(s.locationId) ?? []), s]);
  for (const [locId, group] of byLoc) {
    let rows: Awaited<ReturnType<OpenAQ['latestByLocation']>> = [];
    let latestErr: string | null = null;
    try { rows = await api.latestByLocation(locId); } catch (e) { errors.push(errOf('latest', String(locId), e)); latestErr = (e as Error).message; }
    for (const s of group) {
      try {
        const sum = await cached(cache, `sensor:${s.sensorId}`, HOUR, () => api.sensor(s.sensorId as number));
        if (sum?.datetimeFirstUtc) s.datetimeFirstUtc = sum.datetimeFirstUtc;
        if (sum?.datetimeLastUtc) s.datetimeLastUtc = sum.datetimeLastUtc;
      } catch (e) { errors.push(errOf('sensor', String(s.sensorId), e)); }
      const row = rows.find((r) => r.sensorId === s.sensorId);
      const info: LatestInfo = { value: null, units: s.units, obsUtc: null, obsIst: null, ageHours: null, problem: null, retrievedAtUtc: iso(now) };
      if (latestErr) info.problem = `latest endpoint failed: ${latestErr}`;
      else if (!row) info.problem = 'no latest record returned for this sensor';
      else {
        const t = parseMs(row.datetimeUtc);
        if (t == null) info.problem = `invalid observation timestamp (${JSON.stringify(row.datetimeUtc)})`;
        else if (t > now + 5 * 60_000) info.problem = 'observation timestamp is in the future';
        else if (row.value == null) info.problem = 'latest value missing (treated as no reading, not as zero)';
        else if (row.value < 0 || row.value > 2000) info.problem = `implausible value ${row.value}`;
        else { info.value = row.value; info.obsUtc = iso(t); info.obsIst = toIst(t); info.ageHours = (now - t) / HOUR; }
      }
      s.latest = info;
      // "has data within X": use the validated latest observation time, else the sensor's own last-date metadata
      const lastMs = info.obsUtc ? parseMs(info.obsUtc) : parseMs(s.datetimeLastUtc);
      const ageH = lastMs != null ? (now - lastMs) / HOUR : null;
      s.has24h = ageH != null && ageH <= 24; s.has7d = ageH != null && ageH <= 168; s.has30d = ageH != null && ageH <= 720;
      s.status = sensorStatus(info.value != null ? info.ageHours : ageH, th);
      if (info.value == null && ageH != null) s.notes.push(`latest value unusable (${info.problem}); status from sensor's last-date metadata`);
    }
  }

  // ---- 6. historical hourly data ----
  for (const s of sensors) {
    if (s.isMobile === true) { s.ineligibleReason = 'mobile sensor (position changes)'; }
    else if (s.lat == null || s.lon == null) s.ineligibleReason = 'missing coordinates';
    else if (!unitsOk(s.units)) s.ineligibleReason = `incompatible units "${s.units}"`;
    else if (!s.inRange) s.ineligibleReason = 'farther than 25 km from every ground';
  }
  const scope = sensors.filter((s) => s.inRange);
  const obsRows: ObservationRow[] = [];
  const obsByWindow = new Map<string, Observation[]>();
  const windows: WindowResult[] = [];
  const rawHourly: Record<string, HourlyRecord[]> = {};
  const policy = QC_POLICIES[cfg.qcPolicy ?? 'standard'];

  const fetchWindow = async (label: WindowResult['label'], fromMs: number, toMs: number): Promise<WindowResult> => {
    log(`  window ${label}: ${iso(fromMs)} → ${iso(toMs)}`);
    const sensorsData: { key: string; lat: number; lon: number; timesMs: number[]; byHour: Map<number, number> }[] = [];
    const engineObs: Observation[] = [];
    let sparse = 0;
    const expectedHours = Math.max(1, Math.round((toMs - fromMs) / HOUR));
    for (const s of scope) {
      const win: SensorWindow = {
        label, fromUtc: iso(fromMs), toUtc: iso(toMs), records: 0, uniqueHours: 0, completeness: null, firstUtc: null, lastUtc: null, medianGapMin: null,
        gapCount: 0, longestGapHours: 0, gaps: [], duplicatesDropped: 0, conflictingDuplicates: 0, invalidTimestamps: 0, invalidValues: 0, unitMismatch: false,
        truncated: false, pages: 0, fetchError: null, skipped: null, qc: null, chunks: [], failedChunks: 0,
      };
      s.windows.push(win);
      const first = parseMs(s.datetimeFirstUtc), last = parseMs(s.datetimeLastUtc);
      if ((first != null && first > toMs) || (last != null && last < fromMs)) { win.skipped = 'sensor has no data in this window (by its first/last dates)'; continue; }
      try {
        const chunked = await cached(cache, `hoursc:${s.sensorId}:${Math.floor(fromMs / DAY)}:${Math.floor(toMs / DAY)}:${cfg.chunkDays ?? 30}`, toMs > now - 2 * DAY ? 6 * HOUR : 14 * DAY,
          () => api.hoursChunked(s.sensorId as number, fromMs, toMs, { chunkDays: cfg.chunkDays ?? 30, pageSize: cfg.pageSize ?? 1000 }));
        rawHourly[s.key] = [...(rawHourly[s.key] ?? []), ...chunked.records];
        for (const ch of chunked.chunks) if (ch.error) errors.push({ step: 'hours-chunk', target: `${s.sensorId} ${ch.fromUtc.slice(0, 10)}→${ch.toUtc.slice(0, 10)}`, kind: 'chunk_failed', message: ch.error });
        const c = cleanHourly(chunked.records, now, th.gapHours);
        const q = applyQc(c.points, policy);
        Object.assign(win, c.w, { records: c.points.length, uniqueHours: new Set(c.points.map((p) => Math.round(p.ms / HOUR))).size, truncated: chunked.truncated, pages: chunked.chunks.reduce((n, x) => n + x.pages, 0), qc: q.counts, chunks: chunked.chunks, failedChunks: chunked.failedChunks });
        if (chunked.failedChunks) win.fetchError = `${chunked.failedChunks} chunk(s) could not be downloaded (data from the other chunks was kept)`;
        win.completeness = +Math.min(1, win.uniqueHours / expectedHours).toFixed(3);
        if (win.unitMismatch) { win.skipped = `units "${(c.w as any).units}" are not µg/m³ — excluded`; continue; }
        if (s.ineligibleReason) continue;
        if (q.retained.length < th.minHoursPerSite) { win.skipped = `only ${q.retained.length} usable hourly record(s) (< ${th.minHoursPerSite}) — not used as a site`; sparse++; continue; }
        const sid = s.key;
        const byHour = new Map<number, number>();
        for (const p of q.retained) {
          byHour.set(Math.round(p.ms / HOUR), p.value);
          obsRows.push({ window: label, stationKey: sid, locationId: s.locationId, sensorId: s.sensorId as number, parameter: 'pm25', value: p.value, units: p.rec.units ?? s.units, periodFromUtc: p.rec.periodFromUtc, periodToUtc: iso(p.ms), obsTimeUtc: iso(p.ms), obsTimeIst: toIst(p.ms), aggregation: 'hourly', percentCoverage: p.rec.percentCoverage, provenance: 'replay' });
          engineObs.push({ stationId: sid, name: s.locationName, lat: s.lat as number, lon: s.lon as number, value: p.value, timestamp: iso(p.ms), sensorClass: s.instrumentClass, provenance: 'replay', source: `openaq:${s.provider ?? 'unknown'}`, cadenceMin: 60 });
        }
        sensorsData.push({ key: sid, lat: s.lat as number, lon: s.lon as number, timesMs: q.retained.map((p) => p.ms), byHour });
      } catch (e) { win.fetchError = (e as Error).message; errors.push(errOf('hours', `${s.sensorId}`, e)); }
    }
    // native cadence from a raw sample, only for sensors with data in the window (recent window only)
    if (label === 'recent') {
      for (const s of scope) {
        const w = s.windows[s.windows.length - 1];
        if (!w || w.records === 0) continue;
        try {
          const to = iso(toMs), from = iso(Math.max(fromMs, toMs - DAY));
          const sample = await cached(cache, `raw:${s.sensorId}:${Math.floor(toMs / HOUR / 6)}`, 6 * HOUR, () => api.rawSample(s.sensorId as number, from, to));
          s.nativeCadenceMin = estimateCadenceMin(sample.timesUtc) ?? null;
        } catch (e) { errors.push(errOf('rawSample', `${s.sensorId}`, e)); }
      }
    }
    obsByWindow.set(label, engineObs);
    const assessment = assessSuitability(sensorsData, th);
    if (sparse) { assessment.sparseSensors += sparse; assessment.reasons.push(`${sparse} sensor(s) have fewer than ${th.minHoursPerSite} usable hourly records and are not counted as sites.`); }
    return { label, fromUtc: iso(fromMs), toUtc: iso(toMs), assessment, overlap: overlapStats(sensorsData), observationCount: engineObs.length };
  };

  windows.push(await fetchWindow('recent', now - cfg.historyDays * DAY, now));
  // Expand ONLY if useful: when the recent window is not suitable, look for an earlier window in which more sensors overlapped.
  if (windows[0].assessment.classification !== 'suitable' && cfg.maxExpandedWindows > 0) {
    const intervals = scope.filter((s) => !s.ineligibleReason).map((s) => ({ key: s.key, fromMs: parseMs(s.datetimeFirstUtc) ?? NaN, toMs: parseMs(s.datetimeLastUtc) ?? NaN })).filter((i) => Number.isFinite(i.fromMs) && Number.isFinite(i.toMs));
    const best = bestOverlapWindow(intervals, cfg.historyDays * DAY, now);
    const recentCount = scope.filter((s) => { const w = s.windows[0]; return w && w.records > 0 && !s.ineligibleReason; }).length;
    if (best && best.keys.length >= th.suitable.sites && best.keys.length > recentCount && Math.abs(best.toMs - now) > DAY) {
      log(`  recent window not suitable; ${best.keys.length} sensors' history overlaps ${iso(best.fromMs)} → ${iso(best.toMs)} — fetching it`);
      windows.push(await fetchWindow('historical-overlap', best.fromMs, best.toMs));
    }
  }

  // eligibility: has real hourly data in the selected window
  const rank = { suitable: 2, partial: 1, insufficient: 0 } as const;
  const selected = [...windows].sort((a, b) => rank[b.assessment.classification] - rank[a.assessment.classification] || b.assessment.alignedHours3 - a.assessment.alignedHours3)[0] ?? null;
  const selectedObs = selected ? (obsByWindow.get(selected.label) ?? []) : [];
  for (const s of sensors) {
    if (s.ineligibleReason) continue;
    const w = s.windows.find((x) => selected && x.label === selected.label);
    s.validationEligible = !!w && w.records > 0 && !w.unitMismatch && !w.skipped;
    if (!s.validationEligible) s.ineligibleReason = w?.skipped ?? (w?.fetchError ? `history fetch failed: ${w.fetchError}` : 'no usable records in the selected window');
  }

  // ---- 7. coverage around each ground ----
  const coverage: CoverageByGround[] = cfg.grounds.map((g) => {
    const radii = [...cfg.radiiKm].sort((a, b) => a - b);
    const mine = sensors.filter((s) => s.distancesKm[g.id] != null).sort((a, b) => (a.distancesKm[g.id] as number) - (b.distancesKm[g.id] as number));
    const near = mine[0], nearLive = mine.find((s) => s.has24h);
    return {
      groundId: g.id, name: g.name,
      locationsByRadius: Object.fromEntries(radii.map((r) => [`${r}km`, locCountByRadius.get(`${g.id}:${r}`) ?? 0])),
      pm25SensorsByRadius: Object.fromEntries(radii.map((r) => [`${r}km`, mine.filter((s) => (s.distancesKm[g.id] as number) <= r).length])),
      nearestPm25: near ? { key: near.key, name: near.locationName, km: +(near.distancesKm[g.id] as number).toFixed(2) } : null,
      nearestReporting24h: nearLive ? { key: nearLive.key, name: nearLive.locationName, km: +(nearLive.distancesKm[g.id] as number).toFixed(2) } : null,
    };
  });

  const summary: DiscoverySummary = {
    locations: locs.size, pm25Sensors: sensors.length,
    referenceSensors: sensors.filter((s) => s.instrumentClass === 'reference').length, lowCostSensors: sensors.filter((s) => s.instrumentClass === 'low-cost').length,
    unknownClassSensors: sensors.filter((s) => s.instrumentClass === 'unknown').length,
    live: sensors.filter((s) => s.status === 'live').length, recent24h: sensors.filter((s) => s.has24h).length,
    reporting7d: sensors.filter((s) => s.has7d).length, reporting30d: sensors.filter((s) => s.has30d).length,
    stale: sensors.filter((s) => s.status === 'last-7d' || s.status === 'last-30d' || s.status === 'dormant').length,
    noReadings: sensors.filter((s) => s.status === 'no-readings').length, eligibleForValidation: sensors.filter((s) => s.validationEligible).length,
  };

  return {
    generatedAtUtc: iso(now),
    config: { grounds: cfg.grounds, radiiKm: cfg.radiiKm, extraLocationIds: cfg.extraLocationIds, historyDays: cfg.historyDays, thresholds: th },
    locationsDiscovered: locs.size, locationsWithoutPm25: noPm25, locationsSkippedNoCoordinates: noCoords, sensors, coverage, windows, selectedWindow: selected,
    selectedObservations: selectedObs, allObservationRows: obsRows, errors, apiRequests: api.requests, apiRetries: api.retries, apiFailures: api.failures, summary, rawHourly,
  };
}
