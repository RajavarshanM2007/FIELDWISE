import { DEFAULT_CONFIG, estimateCadenceMin, evaluate, flipAnalysis, valueOfInformation, withConfig } from '@fieldwise/engine';
import type { Config, Ground, Observation } from '@fieldwise/engine';
import type { OpenAQ } from './openaq';
import type { Store } from './store';

export interface GroundConfig extends Ground { radiusKm: number }

/** Ingest: discover stations near each ground, fetch latest PM2.5, store, and snapshot the decision. */
export async function ingest(api: OpenAQ, store: Store, grounds: GroundConfig[], nowMs = Date.now(), cfg: Config = DEFAULT_CONFIG) {
  const summary: Record<string, { stations: number; stored: number; errors: string[] }> = {};
  for (const g of grounds) {
    const s = (summary[g.id] = { stations: 0, stored: 0, errors: [] as string[] });
    let stations;
    try { stations = await api.findStations(g.lat, g.lon, g.radiusKm); }
    catch (e) { s.errors.push(`findStations: ${(e as Error).message}`); continue; } // one ground failing must not stop the others
    s.stations = stations.length;
    const fresh: Observation[] = [];
    for (const st of stations) {
      try {
        const o = await api.latest(st);
        if (o) { fresh.push(o); await store.linkStation(g.id, o.stationId); }
      } catch (e) { s.errors.push(`latest ${st.locationId}: ${(e as Error).message}`); }
    }
    await store.putObservations(fresh);
    s.stored = fresh.length;
    const ev = await evidenceFor(store, g, nowMs);
    const r = evaluate(g, ev, nowMs, cfg);
    await store.putDecision({
      groundId: g.id, at: new Date(nowMs).toISOString(), verdict: r.decision.verdict, mean: r.estimate.mean, lo: r.estimate.lo, hi: r.estimate.hi,
      nUsed: r.estimate.used.length, tau2: r.estimate.tau2, threshold: cfg.threshold, calibrated: cfg.calibrated,
    });
  }
  return summary;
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
