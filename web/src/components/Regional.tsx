import type { LiveGroundSnapshot, LiveStation } from '@fieldwise/engine';
import { TIER_LIMITS } from '@fieldwise/engine';
import { fmt, fmtAge } from '../lib/explain';

export const istOf = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false, year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }) + ' IST';
const TIER_COLOR = { local: 'var(--accent)', regional: 'var(--abstain)', distant: 'var(--muted)' } as const;

/** Station table with MEASUREMENT time and age (computed from `nowMs`). Never shows the retrieval time as a reading time. */
export function StationTable({ stations, nowMs, title }: { stations: LiveStation[]; nowMs: number; title: string }) {
  if (!stations.length) return null;
  return (
    <div>
      <div className="mb-1 text-xs font-medium">{title}</div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-xs">
          <thead className="muted"><tr><th className="py-1">Station</th><th>Tier</th><th>km</th><th>Type</th><th>PM2.5</th><th>Measured at</th><th>Age</th><th>Note</th></tr></thead>
          <tbody>
            {stations.map((s) => {
              const age = s.obsUtc ? (nowMs - Date.parse(s.obsUtc)) / 60000 : null;
              return (
                <tr key={s.stationId} className="border-t border-white/5" style={s.duplicateOf ? { opacity: 0.5 } : undefined}>
                  <td className="py-1 pr-2">{s.name}</td>
                  <td><span className="chip" style={{ color: TIER_COLOR[s.tier], borderColor: TIER_COLOR[s.tier] }}>{s.tier}</span></td>
                  <td>{fmt(s.distKm, 1)}</td><td>{s.sensorClass}</td>
                  <td>{s.value != null ? `${fmt(s.value)} µg/m³` : '—'}</td>
                  <td>{s.obsUtc ? `${s.obsUtc.slice(0, 16).replace('T', ' ')} UTC · ${istOf(s.obsUtc)}` : '—'}</td>
                  <td style={{ color: age != null && age > 180 ? 'var(--abstain)' : undefined }}>{age != null ? fmtAge(Math.max(0, age)) : '—'}</td>
                  <td className="muted">{s.duplicateOf ? `duplicate record of ${s.duplicateOf} (not counted)` : s.problem ?? (s.tier !== 'local' ? 'context only — not decision evidence' : '')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Regional / distant stations: context for a person, deliberately kept out of the decision. */
export function RegionalPanel({ g, nowMs }: { g: LiveGroundSnapshot; nowMs: number }) {
  const ctx = g.stations.filter((s) => s.tier !== 'local');
  return (
    <div className="space-y-2">
      <p className="muted text-xs">
        Local = within {TIER_LIMITS.localKm} km (the only stations the engine may use). Regional ≤ {TIER_LIMITS.regionalKm} km and distant ≤ {TIER_LIMITS.distantKm} km are shown so you can see what is happening nearby, but are <b>never</b> treated as readings at this ground — air quality 50–150 km away says little about this field.
      </p>
      {ctx.length ? <StationTable stations={ctx} nowMs={nowMs} title="Stations outside the local radius (not used)" /> : <p className="muted text-sm">No regional or distant PM2.5 stations with recent data were found.</p>}
    </div>
  );
}
