import { estimateCadenceMin, mergeDuplicateSites } from '@fieldwise/engine';
import type { GroundMeta, ReplayDataset, ReplayPoint, ReplaySite } from '@fieldwise/engine';
import type { OpenAQ } from '../../backend/src/openaq';
import { cached, cleanHourly, unitsOk } from '../../backend/src/discovery';
import type { Cache } from '../../backend/src/discovery';
import { QC_POLICIES, applyQc } from '../../backend/src/qc';
import type { QcCounts, QcPolicy } from '../../backend/src/qc';

export interface ReplayBuildOptions {
  id: string; title: string; ground: GroundMeta; fromMs: number; toMs: number; nowMs: number;
  extraLocationIds?: number[]; radiusKm?: number; policy?: QcPolicy['id']; cache?: Cache; chunkDays?: number; log?: (m: string) => void;
}
const DAY = 86_400_000;

/**
 * Build a historical-replay dataset from REAL OpenAQ hourly data for one place and period.
 *  - actual timestamps and values are preserved; gaps and outages are NOT filled
 *  - records removed by QC are kept in `excluded` so they are not mistaken for outages
 *  - OpenAQ records that describe the same physical site (same coordinates) are merged, and the merge is reported
 *  - only sensors whose own first/last dates overlap the window are downloaded
 */
export async function buildReplayDataset(api: OpenAQ, o: ReplayBuildOptions): Promise<ReplayDataset> {
  const log = o.log ?? (() => {});
  const policy = QC_POLICIES[o.policy ?? 'standard'];
  const ids = new Set<number>(), locs = new Map<number, Awaited<ReturnType<OpenAQ['location']>>>();
  const near = await cached(o.cache, `replay:loc:${o.ground.lat},${o.ground.lon}:${o.radiusKm ?? 25}`, DAY, () => api.locationsNear(o.ground.lat, o.ground.lon, o.radiusKm ?? 25));
  for (const l of near) { ids.add(l.id); locs.set(l.id, l); }
  for (const id of o.extraLocationIds ?? []) { if (ids.has(id)) continue; try { const l = await cached(o.cache, `locmeta:${id}`, DAY, () => api.location(id)); if (l) { ids.add(id); locs.set(id, l); } } catch { /* recorded in api.failures */ } }

  type Cand = { key: string; locationId: number; sensorId: number; name: string; lat: number; lon: number; provider: string | null; cls: ReplaySite['sensorClass']; first: number | null; last: number | null };
  const cands: Cand[] = [];
  for (const l of locs.values()) {
    if (!l || l.lat == null || l.lon == null || l.isMobile === true) continue;
    const s = l.sensors.find((x) => x.parameter === 'pm25');
    if (!s || !unitsOk(s.units)) continue;
    cands.push({ key: `openaq:${l.id}`, locationId: l.id, sensorId: s.id, name: l.name, lat: l.lat, lon: l.lon, provider: l.provider, cls: l.isMonitor === true ? 'reference' : l.isMonitor === false ? 'low-cost' : 'unknown',
      first: l.datetimeFirstUtc ? Date.parse(l.datetimeFirstUtc) : null, last: l.datetimeLastUtc ? Date.parse(l.datetimeLastUtc) : null });
  }
  log(`  ${cands.length} PM2.5 location(s) near the ground`);

  const toMs = Math.min(o.toMs, o.nowMs);
  const qcSummary: Record<string, QcCounts & { cleaning: Record<string, number> }> = {};
  const download: Record<string, unknown> = { perSensor: {} as Record<string, unknown> };
  const merged: { key: string; name: string; lat: number; lon: number; priority: number; series: ReplayPoint[]; cand: Cand; excluded: [number, number, string][] }[] = [];
  const failedChunksTotal = { n: 0 };

  for (const c of cands) {
    const overlaps = (c.first == null || c.first <= toMs) && (c.last == null || c.last >= o.fromMs);
    let series: ReplayPoint[] = [], excluded: [number, number, string][] = [];
    if (overlaps) {
      log(`  downloading ${c.name} (sensor ${c.sensorId})`);
      const ch = await cached(o.cache, `replay:hoursc:${c.sensorId}:${Math.floor(o.fromMs / DAY)}:${Math.floor(toMs / DAY)}`, 7 * DAY, () => api.hoursChunked(c.sensorId, o.fromMs, toMs, { chunkDays: o.chunkDays ?? 30 }));
      failedChunksTotal.n += ch.failedChunks;
      (download.perSensor as any)[c.key] = { sensorId: c.sensorId, chunks: ch.chunks.length, failedChunks: ch.failedChunks, failures: ch.chunks.filter((x) => x.error).map((x) => ({ from: x.fromUtc, to: x.toUtc, error: x.error })) };
      const clean = cleanHourly(ch.records, o.nowMs, 3);
      const q = applyQc(clean.points, policy);
      series = q.retained.map((p) => [p.ms, p.value, p.rec.percentCoverage] as ReplayPoint);
      excluded = q.excluded.map((e) => [e.point.ms, e.point.value, e.reasons.join('+')] as [number, number, string]);
      qcSummary[c.key] = { ...q.counts, cleaning: { invalidTimestamps: clean.w.invalidTimestamps, invalidValues: clean.w.invalidValues, exactDuplicatesDropped: clean.w.duplicatesDropped, conflictingDuplicates: clean.w.conflictingDuplicates } };
    } else (download.perSensor as any)[c.key] = { sensorId: c.sensorId, skipped: 'sensor has no data in the requested period (by its first/last dates)' };
    // newer record wins when two records describe one site
    merged.push({ key: c.key, name: c.name, lat: c.lat, lon: c.lon, priority: c.last ?? 0, series, cand: c, excluded });
  }

  const m = mergeDuplicateSites(merged.map((x) => ({ key: x.key, name: x.name, lat: x.lat, lon: x.lon, priority: x.priority, series: x.series })));
  const sites: ReplaySite[] = [], seriesOut: Record<string, ReplayPoint[]> = {}, excludedOut: ReplayDataset['excluded'] = {};
  for (const s of m.sites) {
    if (!s.series.length) continue; // a site with no data in the window cannot be replayed
    const src = merged.find((x) => x.key === s.key)!;
    sites.push({
      key: s.key, name: s.name, lat: s.lat, lon: s.lon, sensorClass: src.cand.cls, provider: src.cand.provider,
      locationIds: [src.cand.locationId, ...s.mergedFrom.map((k) => merged.find((x) => x.key === k)!.cand.locationId)],
      sensorIds: [src.cand.sensorId, ...s.mergedFrom.map((k) => merged.find((x) => x.key === k)!.cand.sensorId)],
      cadenceMin: estimateCadenceMin(s.series.map((p) => new Date(p[0]).toISOString())) ?? null, mergedFrom: s.mergedFrom,
    });
    seriesOut[s.key] = s.series;
    excludedOut[s.key] = merged.filter((x) => x.key === s.key || s.mergedFrom.includes(x.key)).flatMap((x) => x.excluded).sort((a, b) => a[0] - b[0]);
  }

  const dupNotes = m.duplicates.map((d) => `${[d.kept, ...d.mergedFrom].join(' + ')} are one physical site (${d.reason}); ${d.overlappingInstants} overlapping instants, ${d.conflictingInstants} with different values.`);
  const times = Object.values(seriesOut).flat().map((p) => p[0]);
  return {
    meta: {
      id: o.id, title: o.title, ground: o.ground,
      periodFromUtc: new Date(times.length ? Math.min(...times) : o.fromMs).toISOString(), periodToUtc: new Date(times.length ? Math.max(...times) : toMs).toISOString(),
      generatedAtUtc: new Date(o.nowMs).toISOString(), source: 'OpenAQ v3 /sensors/{id}/hours (CPCB/TNPCB reference monitors via OpenAQ)', provenance: 'replay',
      qcPolicy: policy.id, qcSummary, duplicates: m.duplicates,
      download: { ...download, failedChunks: failedChunksTotal.n, apiRequests: api.requests, apiRetries: api.retries, apiFailures: api.failures },
      notes: [
        `${sites.length} distinct physical site(s) in this replay. This is NOT enough for the 3-site leave-one-station-out validation; no validation is claimed for this dataset.`,
        'Real timestamps and values are preserved; reporting outages and gaps are not filled in. Records removed by quality control are kept separately and shown as excluded, not as outages.',
        'The ground location is a configurable placeholder, not a verified cricket-ground coordinate; the estimate is therefore for that placeholder point.',
        ...dupNotes,
      ],
    },
    sites, series: seriesOut, excluded: excludedOut,
  };
}
