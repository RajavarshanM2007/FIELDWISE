import { DEFAULT_CONFIG, estimateCadenceMin, evaluate, flipAnalysis, valueOfInformation, withConfig } from '@fieldwise/engine';
import type { Config, Ground, Observation } from '@fieldwise/engine';
import type { OpenAQ } from './openaq';
import type { Store } from './store';

export interface GroundConfig extends Ground { radiusKm: number }

export interface IngestSummary { stations: number; stored: number; unchanged: number; errors: string[] }

/**
 * Ingest: discover stations near each ground, fetch latest PM2.5, store, and snapshot the decision.
 * Writes are kept minimal (DynamoDB writes are the costly operation): a reading identical to the stored newest one is skipped,
 * a station is linked to a ground once, and an unchanged decision is not re-snapshotted for 6 hours.
 */
export async function ingest(api: OpenAQ, store: Store, grounds: GroundConfig[], nowMs = Date.now(), cfg: Config = DEFAULT_CONFIG) {
  const summary: Record<string, IngestSummary> = {};
  for (const g of grounds) {
    const s = (summary[g.id] = { stations: 0, stored: 0, unchanged: 0, errors: [] as string[] });
    let stations;
    try { stations = await api.findStations(g.lat, g.lon, g.radiusKm); }
    catch (e) { s.errors.push(`findStations: ${(e as Error).message}`); continue; } // one ground failing must not stop the others
    s.stations = stations.length;
    const linked = new Set(await store.stationsFor(g.id));
    const fresh: Observation[] = [];
    for (const st of stations) {
      try {
        const o = await api.latest(st);
        if (!o) continue;
        if (!linked.has(o.stationId)) { await store.linkStation(g.id, o.stationId); linked.add(o.stationId); }
        const prev = (await store.recentObservations(o.stationId, 1))[0];
        if (prev && prev.timestamp === o.timestamp && prev.value === o.value) s.unchanged++; else fresh.push(o);
      } catch (e) { s.errors.push(`latest ${st.locationId}: ${(e as Error).message}`); }
    }
    if (fresh.length) await store.putObservations(fresh);
    s.stored = fresh.length;
    const ev = await evidenceFor(store, g, nowMs);
    const r = evaluate(g, ev, nowMs, cfg);
    const last = (await store.recentDecisions(g.id, 1))[0];
    const same = last && last.verdict === r.decision.verdict && last.nUsed === r.estimate.used.length && nowMs - Date.parse(last.at) < 6 * 3_600_000;
    if (fresh.length || !same) {
      await store.putDecision({
        groundId: g.id, at: new Date(nowMs).toISOString(), verdict: r.decision.verdict, mean: r.estimate.mean, lo: r.estimate.lo, hi: r.estimate.hi,
        nUsed: r.estimate.used.length, tau2: r.estimate.tau2, threshold: cfg.threshold, calibrated: cfg.calibrated,
      });
    }
  }
  return summary;
}

/**
 * A run "failed" when every ground reported an error and nothing was stored. The Lambda then throws, which counts as a Lambda
 * error (the CloudWatch alarm fires and EventBridge retries once). Partial success is logged but not treated as failure, and no
 * data is invented to fill a failed run — the engine simply keeps using the last real readings, which age out and cause ABSTAIN.
 */
export function ingestFailed(summary: Record<string, IngestSummary>): boolean {
  const all = Object.values(summary);
  return all.length > 0 && all.every((g) => g.errors.length > 0 && g.stored === 0 && g.unchanged === 0);
}

/** Latest observation per linked station, each annotated with its observed reporting cadence (if >= 3 readings). */
export async function evidenceFor(store: Store, g: Ground, _nowMs: number): Promise<Observation[]> {
  const ids = await store.stationsFor(g.id);
  const out: Observation[] = [];
  for (const id of ids) {
    const recent = await store.recentObservations(id, 48);
    if (!recent.length) continue;
    out.push({ ...recent[0], cadenceMin: estimateCadenceMin(recent.map((r) => r.timestamp)) });
  }
  return out;
}

export async function decisionPayload(store: Store, g: Ground, nowMs: number, cfgPatch: Partial<Config> = {}) {
  const cfg = withConfig(cfgPatch);
  const obs = await evidenceFor(store, g, nowMs);
  return {
    ground: g, serverTime: new Date(nowMs).toISOString(), mode: obs.length ? obs[0].provenance : 'none', config: cfg,
    observations: obs,
    evaluation: evaluate(g, obs, nowMs, cfg),
    flip: flipAnalysis(g, obs, nowMs, cfg),
    voi: valueOfInformation(g, obs, nowMs, cfg),
  };
}
