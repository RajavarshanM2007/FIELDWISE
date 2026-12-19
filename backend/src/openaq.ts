import type { Observation, SensorClass } from '@fieldwise/engine';

/**
 * OpenAQ v3 client (https://docs.openaq.org). Requires an API key sent as the `X-API-Key` header.
 * The key is held privately and is never included in URLs, error messages, logs or cache keys.
 *
 * Reliability: 429 and 5xx responses and network errors are retried with exponential backoff (+ jitter), honouring
 * Retry-After / x-ratelimit-reset when the server provides them. Auth (401/403), not-found (404) and invalid-request
 * (422) errors are NOT retried and surface as typed `OpenAQError`s.
 *
 * All parsers tolerate missing fields and return null/empty instead of guessing. Timestamps are returned as the raw
 * strings the API sent so callers can detect invalid ones; they are never replaced by the fetch time.
 */
export type OpenAQErrorKind = 'auth' | 'forbidden' | 'not_found' | 'invalid_request' | 'rate_limited' | 'server' | 'timeout' | 'network' | 'bad_response';
export class OpenAQError extends Error {
  constructor(public status: number, public kind: OpenAQErrorKind, msg: string) { super(msg); this.name = 'OpenAQError'; }
}

export interface Station {
  locationId: number; sensorId: number; name: string; lat: number; lon: number;
  provider: string; isMonitor: boolean | null; isMobile: boolean; datetimeLastUtc: string | null;
}
export interface RateLimit { limit?: string; remaining?: string; reset?: string; used?: string }
export type Fetcher = (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; headers: { get(k: string): string | null }; json(): Promise<any> }>;

export interface ClientOptions { maxRetries?: number; baseDelayMs?: number; maxDelayMs?: number; sleep?: (ms: number) => Promise<void>; jitter?: () => number }

const BASE = 'https://api.openaq.org/v3';
const kindFor = (s: number): OpenAQErrorKind => (s === 401 ? 'auth' : s === 403 ? 'forbidden' : s === 404 ? 'not_found' : s === 422 || s === 400 ? 'invalid_request' : s === 408 || s === 504 ? 'timeout' : s === 429 ? 'rate_limited' : s >= 500 ? 'server' : 'bad_response');

export interface SensorInfo { id: number; name: string; parameter: string; units: string; displayName?: string }
export interface LocationInfo {
  id: number; name: string; locality: string | null; timezone: string | null; country: string | null;
  lat: number | null; lon: number | null;
  provider: string | null; owner: string | null;
  isMonitor: boolean | null; isMobile: boolean | null;
  instruments: string[]; sensors: SensorInfo[];
  datetimeFirstUtc: string | null; datetimeLastUtc: string | null;
}
export interface LatestRow { sensorId: number; value: number | null; datetimeUtc: string | null; datetimeLocal: string | null }
export interface SensorSummary { id: number; datetimeFirstUtc: string | null; datetimeLastUtc: string | null; latestValue: number | null; latestUtc: string | null }
export interface HourlyRecord { value: number; periodFromUtc: string | null; periodToUtc: string | null; units: string | null; expectedCount: number | null; observedCount: number | null; percentCoverage: number | null }
export interface Paged<T> { records: T[]; pages: number; truncated: boolean }
/** Every request that ultimately failed (after retries). Parameters are recorded; the API key never is. */
export interface FailedRequest { path: string; params: Record<string, string | number>; status: number; kind: OpenAQErrorKind; message: string; atUtc: string }
export interface ChunkLog { fromUtc: string; toUtc: string; records: number; pages: number; truncated: boolean; splitFrom: boolean; error: string | null }
export interface ChunkedHours { records: HourlyRecord[]; chunks: ChunkLog[]; failedChunks: number; truncated: boolean }
export interface BboxLocation { id: number; name: string; lat: number | null; lon: number | null; provider: string | null; isMonitor: boolean | null; isMobile: boolean | null; datetimeLastUtc: string | null; pm25SensorId: number | null }

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const str = (x: unknown): string | null => (typeof x === 'string' && x.length ? x : null);

export function parseLocation(loc: any): LocationInfo | null {
  if (!loc || typeof loc.id !== 'number') return null;
  const c = loc.coordinates;
  return {
    id: loc.id, name: String(loc.name ?? `location-${loc.id}`), locality: str(loc.locality), timezone: str(loc.timezone), country: str(loc.country?.name ?? loc.country?.code),
    lat: num(c?.latitude), lon: num(c?.longitude),
    provider: str(loc.provider?.name), owner: str(loc.owner?.name),
    isMonitor: typeof loc.isMonitor === 'boolean' ? loc.isMonitor : null, isMobile: typeof loc.isMobile === 'boolean' ? loc.isMobile : null,
    instruments: (loc.instruments ?? []).map((i: any) => str(i?.name)).filter(Boolean) as string[],
    sensors: (loc.sensors ?? []).filter((s: any) => typeof s?.id === 'number').map((s: any) => ({
      id: s.id, name: String(s.name ?? ''), parameter: String(s.parameter?.name ?? 'unknown'), units: String(s.parameter?.units ?? ''), displayName: str(s.parameter?.displayName) ?? undefined,
    })),
    datetimeFirstUtc: str(loc.datetimeFirst?.utc), datetimeLastUtc: str(loc.datetimeLast?.utc),
  };
}

export class OpenAQ {
  lastRateLimit: RateLimit = {};
  requests = 0;
  retries = 0;
  failures: FailedRequest[] = [];
  private last = 0;
  private opt: Required<ClientOptions>;
  constructor(private apiKey: string, private fetcher: Fetcher = fetch as unknown as Fetcher, private minGapMs = 0, opts: ClientOptions = {}) {
    this.opt = { maxRetries: 4, baseDelayMs: 1000, maxDelayMs: 30000, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), jitter: () => Math.random() * 250, ...opts };
  }

  private backoff(attempt: number) { return Math.min(this.opt.maxDelayMs, this.opt.baseDelayMs * 2 ** attempt + this.opt.jitter()); }

  /** One logical request: retries inside, and any final failure is recorded in `failures` before being rethrown. */
  protected async get(path: string, params: Record<string, string | number> = {}): Promise<any> {
    try { return await this.attempt(path, params); }
    catch (e) {
      if (e instanceof OpenAQError) this.failures.push({ path, params, status: e.status, kind: e.kind, message: e.message, atUtc: new Date().toISOString() });
      throw e;
    }
  }

  private async attempt(path: string, params: Record<string, string | number> = {}): Promise<any> {
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]): [string, string] => [k, String(v)])).toString();
    const url = `${BASE}${path}${qs ? `?${qs}` : ''}`;
    for (let attempt = 0; ; attempt++) {
      const gap = this.minGapMs - (Date.now() - this.last);
      if (gap > 0) await this.opt.sleep(gap);
      this.last = Date.now();
      this.requests++;
      let res: Awaited<ReturnType<Fetcher>>;
      try {
        res = await this.fetcher(url, { headers: { 'X-API-Key': this.apiKey, Accept: 'application/json' } });
      } catch {
        if (attempt >= this.opt.maxRetries) throw new OpenAQError(0, 'network', `OpenAQ network error for ${path} after ${attempt + 1} attempts`);
        this.retries++;
        await this.opt.sleep(this.backoff(attempt));
        continue;
      }
      this.lastRateLimit = {
        limit: res.headers.get('x-ratelimit-limit') ?? undefined, remaining: res.headers.get('x-ratelimit-remaining') ?? undefined,
        reset: res.headers.get('x-ratelimit-reset') ?? undefined, used: res.headers.get('x-ratelimit-used') ?? undefined,
      };
      if (res.ok) {
        try { return await res.json(); } catch { throw new OpenAQError(res.status, 'bad_response', `OpenAQ returned invalid JSON for ${path}`); }
      }
      const kind = kindFor(res.status);
      if ((kind === 'rate_limited' || kind === 'server' || kind === 'timeout') && attempt < this.opt.maxRetries) {
        this.retries++;
        const hinted = Number(res.headers.get('retry-after') ?? this.lastRateLimit.reset);
        const wait = res.status === 429 && Number.isFinite(hinted) && hinted > 0 ? Math.min(this.opt.maxDelayMs, hinted * 1000) : this.backoff(attempt);
        await this.opt.sleep(wait);
        continue;
      }
      let detail = '';
      try { const b = await res.json(); detail = String(b?.detail ?? b?.message ?? '').slice(0, 160); } catch { /* body optional */ }
      throw new OpenAQError(res.status, kind, `OpenAQ ${res.status} (${kind}) for ${path}${detail ? `: ${detail}` : ''}`);
    }
  }

  /** Cheap authenticated call. Throws OpenAQError(auth|forbidden) if the key is rejected. */
  async verifyAuth(): Promise<{ ok: true; rateLimit: RateLimit }> {
    await this.get('/locations', { limit: 1 });
    return { ok: true, rateLimit: this.lastRateLimit };
  }

  /** All locations (any parameter) within radius of a point. OpenAQ caps the radius at 25 km. */
  async locationsNear(lat: number, lon: number, radiusKm: number, pageSize = 1000): Promise<LocationInfo[]> {
    const out: LocationInfo[] = [];
    for (let page = 1; page <= 20; page++) {
      const j = await this.get('/locations', { coordinates: `${lat},${lon}`, radius: Math.min(25000, Math.round(radiusKm * 1000)), limit: pageSize, page });
      const results: any[] = j?.results ?? [];
      for (const r of results) { const l = parseLocation(r); if (l) out.push(l); }
      if (results.length < pageSize) break;
    }
    return out;
  }

  async location(id: number): Promise<LocationInfo | null> {
    const j = await this.get(`/locations/${id}`);
    return parseLocation((j?.results ?? [])[0]);
  }

  /** Latest value per sensor at a location. `datetimeUtc` is the ORIGINAL measurement time as sent by the API. */
  async latestByLocation(id: number): Promise<LatestRow[]> {
    const j = await this.get(`/locations/${id}/latest`);
    return (j?.results ?? []).filter((r: any) => typeof r?.sensorsId === 'number').map((r: any) => ({
      sensorId: r.sensorsId, value: num(r.value), datetimeUtc: str(r.datetime?.utc), datetimeLocal: str(r.datetime?.local),
    }));
  }

  async sensor(id: number): Promise<SensorSummary | null> {
    const j = await this.get(`/sensors/${id}`);
    const r = (j?.results ?? [])[0];
    if (!r) return null;
    return { id, datetimeFirstUtc: str(r.datetimeFirst?.utc), datetimeLastUtc: str(r.datetimeLast?.utc), latestValue: num(r.latest?.value), latestUtc: str(r.latest?.datetime?.utc) };
  }

  /** Hourly aggregates for a sensor. Each record keeps both ends of its averaging period. Paginated. */
  async hours(sensorId: number, fromIso: string, toIso: string, pageSize = 1000, maxPages = 50): Promise<Paged<HourlyRecord>> {
    const records: HourlyRecord[] = [];
    let pages = 0, truncated = false;
    for (let page = 1; page <= maxPages; page++) {
      const j = await this.get(`/sensors/${sensorId}/hours`, { datetime_from: fromIso, datetime_to: toIso, limit: pageSize, page });
      pages++;
      const results: any[] = j?.results ?? [];
      for (const r of results) {
        const v = num(r?.value);
        if (v == null) continue;
        records.push({
          value: v, periodFromUtc: str(r.period?.datetimeFrom?.utc), periodToUtc: str(r.period?.datetimeTo?.utc), units: str(r.parameter?.units),
          expectedCount: num(r.coverage?.expectedCount), observedCount: num(r.coverage?.observedCount), percentCoverage: num(r.coverage?.percentCoverage),
        });
      }
      if (results.length < pageSize) return { records, pages, truncated };
      if (page === maxPages) truncated = true;
    }
    return { records, pages, truncated };
  }

  /**
   * Hourly aggregates over a long range, downloaded in windows (default 30 days) because a single large request can time out
   * (HTTP 408 was observed for a 295-day request). Behaviour:
   *  - consecutive chunks overlap by one hour so a record on a boundary can never be lost; duplicates are removed afterwards by period key
   *  - a chunk that still fails after the client's retries is split in half and retried (down to `minChunkMs`)
   *  - a chunk that cannot be fetched is LOGGED and skipped; everything already downloaded is kept (partial success is preserved)
   */
  async hoursChunked(sensorId: number, fromMs: number, toMs: number, o: { chunkDays?: number; pageSize?: number; maxPages?: number; minChunkMs?: number } = {}): Promise<ChunkedHours> {
    const chunkMs = (o.chunkDays ?? 30) * 86_400_000, minChunk = o.minChunkMs ?? 86_400_000, overlap = 3_600_000;
    const records: HourlyRecord[] = [], chunks: ChunkLog[] = [];
    const seen = new Set<string>();
    const run = async (a: number, b: number, splitFrom: boolean): Promise<void> => {
      try {
        const p = await this.hours(sensorId, new Date(a).toISOString(), new Date(b).toISOString(), o.pageSize ?? 1000, o.maxPages ?? 50);
        let added = 0;
        for (const r of p.records) { const k = `${r.periodFromUtc}|${r.periodToUtc}`; if (seen.has(k)) continue; seen.add(k); records.push(r); added++; }
        chunks.push({ fromUtc: new Date(a).toISOString(), toUtc: new Date(b).toISOString(), records: added, pages: p.pages, truncated: p.truncated, splitFrom, error: null });
      } catch (e) {
        const retryable = e instanceof OpenAQError && (e.kind === 'timeout' || e.kind === 'server' || e.kind === 'rate_limited' || e.kind === 'network');
        if (retryable && b - a > minChunk * 2) { const mid = a + Math.floor((b - a) / 2); await run(a, mid, true); await run(mid - overlap, b, true); return; }
        chunks.push({ fromUtc: new Date(a).toISOString(), toUtc: new Date(b).toISOString(), records: 0, pages: 0, truncated: false, splitFrom, error: (e as Error).message });
      }
    };
    for (let s = fromMs; s < toMs; s += chunkMs) await run(s === fromMs ? s : s - overlap, Math.min(toMs, s + chunkMs), false);
    return { records, chunks, failedChunks: chunks.filter((c) => c.error).length, truncated: chunks.some((c) => c.truncated) };
  }

  /** PM2.5 locations inside a bounding box (OpenAQ's radius search is capped at 25 km; a box reaches further). */
  async locationsInBbox(minLon: number, minLat: number, maxLon: number, maxLat: number, pageSize = 1000): Promise<BboxLocation[]> {
    const out: BboxLocation[] = [];
    for (let page = 1; page <= 20; page++) {
      const j = await this.get('/locations', { bbox: `${minLon},${minLat},${maxLon},${maxLat}`, parameters_id: 2, limit: pageSize, page });
      const results: any[] = j?.results ?? [];
      for (const r of results) {
        const l = parseLocation(r);
        if (!l) continue;
        out.push({ id: l.id, name: l.name, lat: l.lat, lon: l.lon, provider: l.provider, isMonitor: l.isMonitor, isMobile: l.isMobile, datetimeLastUtc: l.datetimeLastUtc, pm25SensorId: l.sensors.find((s) => s.parameter === 'pm25')?.id ?? null });
      }
      if (results.length < pageSize) break;
    }
    return out;
  }

  /** First page only of raw (native-frequency) measurements — used to learn the sensor's real reporting cadence. */
  async rawSample(sensorId: number, fromIso: string, toIso: string, limit = 1000): Promise<{ timesUtc: string[] }> {
    const j = await this.get(`/sensors/${sensorId}/measurements`, { datetime_from: fromIso, datetime_to: toIso, limit, page: 1 });
    const times: string[] = [];
    for (const r of j?.results ?? []) { const t = str(r?.period?.datetimeTo?.utc) ?? str(r?.period?.datetimeFrom?.utc); if (t && num(r?.value) != null) times.push(t); }
    return { timesUtc: times };
  }

  // ---- used by the ingest Lambda (unchanged behaviour) ----

  /** Locations within radius that expose a PM2.5 sensor. */
  async findStations(lat: number, lon: number, radiusKm: number): Promise<Station[]> {
    const out: Station[] = [];
    for (const l of await this.locationsNear(lat, lon, radiusKm, 100)) {
      const s = l.sensors.find((x) => x.parameter === 'pm25');
      if (!s || l.lat == null || l.lon == null) continue;
      out.push({ locationId: l.id, sensorId: s.id, name: l.name, lat: l.lat, lon: l.lon, provider: l.provider ?? 'unknown', isMonitor: l.isMonitor, isMobile: l.isMobile === true, datetimeLastUtc: l.datetimeLastUtc });
    }
    return out;
  }

  /** Latest PM2.5 value for a station's sensor (measurement time, not fetch time). */
  async latest(st: Station): Promise<Observation | null> {
    const r = (await this.latestByLocation(st.locationId)).find((x) => x.sensorId === st.sensorId);
    if (!r || r.value == null || !r.datetimeUtc || !Number.isFinite(Date.parse(r.datetimeUtc))) return null;
    return toObservation(st, r.value, r.datetimeUtc, 'measured');
  }

  /** Raw measurements for a sensor between two instants (paged). */
  async history(st: Station, fromIso: string, toIso: string, provenance: Observation['provenance'] = 'replay'): Promise<Observation[]> {
    const out: Observation[] = [];
    for (let page = 1; page <= 20; page++) {
      const j = await this.get(`/sensors/${st.sensorId}/measurements`, { datetime_from: fromIso, datetime_to: toIso, limit: 1000, page });
      const results: any[] = j?.results ?? [];
      for (const r of results) {
        const t = r?.period?.datetimeTo?.utc ?? r?.period?.datetimeFrom?.utc;
        if (typeof r?.value === 'number' && t && Number.isFinite(Date.parse(t))) out.push(toObservation(st, r.value, t, provenance));
      }
      if (results.length < 1000) break;
    }
    return out;
  }
}

/** Instrument class from OpenAQ's own `isMonitor` metadata only; absent metadata => 'unknown' (never guessed). */
export const sensorClass = (st: { isMonitor: boolean | null }): SensorClass => (st.isMonitor === true ? 'reference' : st.isMonitor === false ? 'low-cost' : 'unknown');

export function toObservation(st: Station, value: number, timestampUtc: string, provenance: Observation['provenance']): Observation {
  return {
    stationId: `openaq:${st.locationId}`, name: st.name, lat: st.lat, lon: st.lon, value, timestamp: new Date(timestampUtc).toISOString(),
    sensorClass: sensorClass(st), provenance, source: `openaq:${st.provider}`,
  };
}
