import { haversineKm, tierOf } from '@fieldwise/engine';
import type { GroundMeta, LiveGroundSnapshot, LiveSnapshot, LiveStation } from '@fieldwise/engine';
import type { OpenAQ } from '../../backend/src/openaq';
import { sensorClass } from '../../backend/src/openaq';

/**
 * Live snapshot: the latest real observation for every station around each ground, tiered local / regional / distant.
 *  - `obsUtc` is the MEASUREMENT time the API reports. `retrievedAtUtc` is when we asked. They are never mixed up.
 *  - Local = ≤ 25 km (the only tier that is ever decision evidence). Regional ≤ 100 km and distant ≤ 200 km are context.
 *  - Nothing is claimed "live" here; the app decides that from observation age at view time (see liveStatus in the engine).
 */
export async function buildLiveSnapshot(api: OpenAQ, grounds: GroundMeta[], nowMs: number, log: (m: string) => void = () => {}, opts: { regionalMax?: number; distantMax?: number } = {}): Promise<LiveSnapshot> {
  const out: LiveGroundSnapshot[] = [];
  for (const g of grounds) {
    log(`  ${g.id}: local stations`);
    const stations: LiveStation[] = [];
    const localIds = new Set<number>();
    try {
      for (const l of await api.locationsNear(g.lat, g.lon, 25)) {
        const sensor = l.sensors.find((s) => s.parameter === 'pm25');
        if (!sensor || l.lat == null || l.lon == null) continue;
        localIds.add(l.id);
        const dist = haversineKm(g.lat, g.lon, l.lat, l.lon);
        let row = null, problem: string | null = null;
        try { row = (await api.latestByLocation(l.id)).find((r) => r.sensorId === sensor.id) ?? null; if (!row) problem = 'no latest record returned'; }
        catch (e) { problem = `latest failed: ${(e as Error).message}`; }
        const t = row?.datetimeUtc ? Date.parse(row.datetimeUtc) : NaN;
        if (row && !Number.isFinite(t)) problem = `invalid observation timestamp (${JSON.stringify(row.datetimeUtc)})`;
        else if (row && t > nowMs + 5 * 60_000) problem = 'observation timestamp is in the future';
        else if (row && row.value == null) problem = 'latest value missing (not treated as zero)';
        const ok = row && !problem;
        stations.push({
          stationId: `openaq:${l.id}`, locationId: l.id, name: l.name, lat: l.lat, lon: l.lon, distKm: +dist.toFixed(2), tier: tierOf(dist) ?? 'distant',
          sensorClass: sensorClass({ isMonitor: l.isMonitor }), provider: l.provider, isMobile: l.isMobile === true,
          value: ok ? (row!.value as number) : null, obsUtc: ok ? new Date(t).toISOString() : null, problem,
        });
      }
    } catch (e) { log(`    local search failed: ${(e as Error).message}`); }

    // one physical site can appear as several OpenAQ records (e.g. a legacy and a current provider): keep the newest, mark the rest
    const locals = stations.filter((s) => s.tier === 'local');
    for (const s of locals) {
      if (s.duplicateOf) continue;
      const twins = locals.filter((x) => x !== s && !x.duplicateOf && haversineKm(s.lat, s.lon, x.lat, x.lon) <= 0.05);
      for (const t of twins) {
        const newer = (Date.parse(s.obsUtc ?? '') || 0) >= (Date.parse(t.obsUtc ?? '') || 0);
        (newer ? t : s).duplicateOf = (newer ? s : t).stationId;
      }
    }

    log(`  ${g.id}: regional context (bounding box)`);
    try {
      const dLat = 2.0, dLon = 2.0 / Math.cos((g.lat * Math.PI) / 180);
      const box = await api.locationsInBbox(g.lon - dLon, g.lat - dLat, g.lon + dLon, g.lat + dLat);
      const cand = box
        .filter((b) => !localIds.has(b.id) && b.lat != null && b.lon != null && b.isMobile !== true && b.datetimeLastUtc && b.pm25SensorId != null && nowMs - Date.parse(b.datetimeLastUtc) <= 7 * 86_400_000)
        .map((b) => ({ b, d: haversineKm(g.lat, g.lon, b.lat as number, b.lon as number) }))
        .map((x) => ({ ...x, tier: tierOf(x.d) })).filter((x) => x.tier === 'regional' || x.tier === 'distant');
      const pick = [...cand.filter((x) => x.tier === 'regional').sort((a, b) => a.d - b.d).slice(0, opts.regionalMax ?? 5), ...cand.filter((x) => x.tier === 'distant').sort((a, b) => a.d - b.d).slice(0, opts.distantMax ?? 3)];
      for (const { b, d, tier } of pick) {
        let value: number | null = null, obs: string | null = null, problem: string | null = null;
        try {
          const r = (await api.latestByLocation(b.id)).find((x) => x.sensorId === b.pm25SensorId);
          const t = r?.datetimeUtc ? Date.parse(r.datetimeUtc) : NaN;
          if (r && r.value != null && Number.isFinite(t) && t <= nowMs + 5 * 60_000) { value = r.value; obs = new Date(t).toISOString(); } else problem = 'no valid latest reading';
        } catch (e) { problem = `latest failed: ${(e as Error).message}`; }
        stations.push({ stationId: `openaq:${b.id}`, locationId: b.id, name: b.name, lat: b.lat as number, lon: b.lon as number, distKm: +d.toFixed(1), tier: tier as 'regional' | 'distant', sensorClass: sensorClass({ isMonitor: b.isMonitor }), provider: b.provider, isMobile: false, value, obsUtc: obs, problem });
      }
    } catch (e) { log(`    regional search failed: ${(e as Error).message}`); }
    stations.sort((a, b) => a.distKm - b.distKm);
    out.push({ ground: g, stations });
  }
  return {
    retrievedAtUtc: new Date(nowMs).toISOString(), source: 'OpenAQ v3 (/locations, /locations/{id}/latest)', grounds: out, apiRequests: api.requests,
    failures: api.failures.map((f) => ({ path: f.path, status: f.status, kind: f.kind, message: f.message })),
  };
}
