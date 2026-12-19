import type { Config, Estimate } from '@fieldwise/engine';
import { fmt, fmtAge } from '../lib/explain';
import { ProvBadge, label } from './ui';

const REASON: Record<string, (c: Config) => string> = {
  invalid_value: () => 'Not a valid PM2.5 value',
  future_timestamp: () => 'Timestamp is in the future',
  stale: (c) => `Older than the ${Math.round(c.maxAgeMin / 60)} h freshness limit`,
  too_far: (c) => `Farther than ${c.maxDistanceKm} km — not local evidence`,
  superseded: () => 'Replaced by a newer reading from the same station',
};

/**
 * One clean comparison of every reading the engine saw: who, how much, how old, how far, how much it counts, and — for
 * anything left out — exactly why. Weight bars are shares of the combined estimate (they sum to 100 % across used readings).
 */
export default function EvidenceTable({ est, cfg }: { est: Estimate; cfg: Config }) {
  const maxW = Math.max(0.0001, ...est.used.map((u) => u.weight));
  return (
    <div>
      <div className="ev-row !border-t-0 !py-2 max-sm:hidden" aria-hidden>
        {['Sensor', 'PM2.5', 'Weight in the estimate', 'Age · distance'].map((h) => <span key={h} className="eyebrow !text-[.62rem]" style={{ color: 'var(--faint)' }}>{h}</span>)}
      </div>
      {est.used.map((u) => (
        <div key={u.obs.stationId} className="ev-row">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><span className="pulse-dot" style={{ color: 'var(--go)' }} aria-hidden /><span className="font-medium">{label(u.obs)}</span><span className="muted text-xs">{u.obs.sensorClass}</span></div>
            <div className="mt-1 flex flex-wrap items-center gap-2"><ProvBadge p={u.obs.provenance} modified={u.obs.modified} /><span className="chip" style={{ color: 'var(--go)' }}>used</span>{u.overdue && <span className="chip" style={{ color: 'var(--abstain)' }} title="Older than twice its usual reporting gap">overdue</span>}</div>
          </div>
          <div className="serif tnum text-2xl">{fmt(u.obs.value)}<span className="muted ml-1 text-xs" style={{ fontFamily: 'var(--sans)' }}>µg/m³</span></div>
          <div><div className="wbar" role="img" aria-label={`${Math.round(u.weight * 100)} percent of the estimate`}><i style={{ width: `${(u.weight / maxW) * 100}%` }} /></div><div className="muted tnum mt-1 text-xs">{Math.round(u.weight * 100)} % · ±{fmt(u.sigma, 1)} error</div></div>
          <div className="tnum text-sm"><span style={u.ageMin > 180 ? { color: 'var(--abstain)' } : undefined}>{fmtAge(u.ageMin)} old</span><span className="muted"> · {fmt(u.distKm, 1)} km</span></div>
        </div>
      ))}
      {est.excluded.map((x, i) => (
        <div key={`${x.obs.stationId}-${i}`} className="ev-row off">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{label(x.obs)}</span><span className="muted text-xs">{x.obs.sensorClass}</span></div>
            <div className="mt-1 flex flex-wrap items-center gap-2"><ProvBadge p={x.obs.provenance} modified={x.obs.modified} /><span className="chip" style={{ color: 'var(--muted)' }}>not used</span></div>
          </div>
          <div className="serif tnum text-2xl" style={{ color: 'var(--muted)' }}>{fmt(x.obs.value)}</div>
          <div className="text-sm" style={{ color: 'var(--abstain)' }}>{(REASON[x.reason] ?? (() => x.reason))(cfg)}</div>
          <div className="tnum text-sm muted">{fmtAge(Math.max(0, x.ageMin))} old · {fmt(x.distKm, 1)} km</div>
        </div>
      ))}
      {est.used.length + est.excluded.length === 0 && <p className="muted py-4 text-sm">No readings were supplied for this ground.</p>}
    </div>
  );
}
