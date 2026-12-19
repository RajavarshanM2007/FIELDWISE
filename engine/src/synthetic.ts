import type { Ground, Observation, SensorClass } from './types';

/**
 * SYNTHETIC DATA — every observation produced here has provenance 'simulated'.
 * It exists for (1) tests of the machinery and (2) the clearly-labelled stress-test scenarios in the UI.
 * Nothing here is a real measurement and no result computed from it may be presented as validation.
 */

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

export interface Scenario {
  id: string; title: string; story: string;
  ground: Ground; observations: Observation[];
}

const KM_LAT = 1 / 110.574;
const kmLon = (lat: number) => 1 / (111.32 * Math.cos((lat * Math.PI) / 180));
/** place a point `km` away from origin at compass bearing `deg` */
function offset(lat: number, lon: number, km: number, deg: number) {
  const r = (deg * Math.PI) / 180;
  return { lat: lat + km * Math.cos(r) * KM_LAT, lon: lon + km * Math.sin(r) * kmLon(lat) };
}

/** Three stress-test scenarios mirroring the original brief. Anchored to `nowMs` so ages are exact. */
export function scenarios(nowMs: number, origin = { lat: 12.9692, lon: 79.1559 }): Scenario[] {
  const mk = (sid: string, name: string, g: Ground, km: number, bearing: number, value: number, ageMin: number, cls: SensorClass, cadenceMin = 60): Observation => {
    const p = offset(g.lat, g.lon, km, bearing);
    return { stationId: `${g.id}-${sid}`, name, lat: p.lat, lon: p.lon, value, timestamp: new Date(nowMs - ageMin * 60000).toISOString(), sensorClass: cls, provenance: 'simulated', source: `scenario:${g.id}`, cadenceMin };
  };
  const A: Ground = { id: 'A', name: 'Ground A — Main Field', lat: origin.lat, lon: origin.lon };
  const B: Ground = { id: 'B', name: 'Ground B — North Oval', ...offset(origin.lat, origin.lon, 4, 20) };
  const C: Ground = { id: 'C', name: 'Ground C — East Pitch', ...offset(origin.lat, origin.lon, 4, 100) };
  return [
    { id: 'A', title: 'Close, fresh, agreeing', story: 'Two stations within 2 km, reporting minutes ago, in agreement.', ground: A,
      observations: [mk('s1', 'Campus Monitor', A, 0.8, 40, 38, 12, 'reference'), mk('s2', 'Gate Sensor', A, 1.6, 200, 42, 18, 'low-cost')] },
    { id: 'B', title: 'Looks clean — but stale and far', story: 'Both readings look good, but they are 7–12 km away and hours old.', ground: B,
      observations: [mk('s1', 'Town Monitor', B, 7, 300, 44, 230, 'reference'), mk('s2', 'Highway Sensor', B, 12, 150, 50, 330, 'low-cost')] },
    { id: 'C', title: 'Nearby stations disagree', story: 'Three fresh nearby stations that cannot all be right.', ground: C,
      observations: [mk('s1', 'East Gate', C, 1.5, 10, 34, 15, 'low-cost'), mk('s2', 'Hostel Block', C, 2.2, 190, 96, 20, 'low-cost'), mk('s3', 'Market Road', C, 3.1, 250, 64, 25, 'low-cost')] },
  ];
}

/** Multi-station time series from a shared latent field + per-station bias/noise, for exercising backtest code. */
export function generateHistory(opts: { seed?: number; hours?: number; endMs?: number; spacingKm?: number; stations?: number; origin?: { lat: number; lon: number }; dropout?: number } = {}): Observation[] {
  const r = mulberry32(opts.seed ?? 7);
  const hours = opts.hours ?? 24 * 14, endMs = opts.endMs ?? Date.UTC(2026, 11, 1), n = opts.stations ?? 5;
  const o = opts.origin ?? { lat: 12.9692, lon: 79.1559 };
  const st = Array.from({ length: n }, (_, i) => {
    const p = offset(o.lat, o.lon, 1 + r() * (opts.spacingKm ?? 12), r() * 360);
    return { id: `S${i + 1}`, ...p, bias: 1 + 0.1 * gauss(r), cls: (i % 2 ? 'low-cost' : 'reference') as SensorClass };
  });
  const out: Observation[] = [];
  let level = Math.log(60);
  for (let h = 0; h < hours; h++) {
    level = 0.97 * level + 0.03 * Math.log(60) + 0.12 * gauss(r);
    const t = endMs - (hours - h) * 3600000;
    for (const s of st) {
      if (r() < (opts.dropout ?? 0.1)) continue;
      const local = Math.exp(level + 0.1 * gauss(r)) * s.bias;
      out.push({ stationId: s.id, name: s.id, lat: s.lat, lon: s.lon, value: Math.max(1, local), timestamp: new Date(t).toISOString(), sensorClass: s.cls, provenance: 'simulated', source: 'synthetic:generateHistory', cadenceMin: 60 });
    }
  }
  return out;
}
