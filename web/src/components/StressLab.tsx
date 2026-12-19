import { singleFlipsFor } from '@fieldwise/engine';
import type { Config, Ground, Observation } from '@fieldwise/engine';
import type { Evaluation } from '@fieldwise/engine';
import { NO_MOD, applyMods, isMod } from '../lib/data';
import type { Mod } from '../lib/data';
import { fmt, fmtAge } from '../lib/explain';
import { ProvBadge, label } from './ui';

const MAXV = 220;

/**
 * Evidence + stress lab in one: every row is a real observation. Drag a reading, age it, or kill the sensor and the
 * verdict above recomputes with the SAME engine. The tick marks on each slider are that station's computed flip
 * points (others held as currently set) — drag across one and watch the decision change.
 */
export function StressLab({ ground, original, mods, setMods, ev, cfg, nowMs }: {
  ground: Ground; original: Observation[]; mods: Record<string, Mod>; setMods: (m: Record<string, Mod>) => void;
  ev: Evaluation; cfg: Config; nowMs: number;
}) {
  const set = (id: string, patch: Partial<Mod>) => setMods({ ...mods, [id]: { ...(mods[id] ?? NO_MOD), ...patch } });
  const originalById = new Map(original.map((o) => [o.stationId, o]));
  const rows = original;

  return (
    <div className="space-y-3">
      {rows.map((o) => {
        const m = mods[o.stationId] ?? NO_MOD;
        const used = ev.estimate.used.find((u) => u.obs.stationId === o.stationId);
        const current = m.value ?? o.value;
        // flip points for this station with its own value edit reset (age/removal kept, other stations as set)
        const without = { ...mods, [o.stationId]: { ...m, value: null, removed: false } };
        const marks = m.removed ? [] : singleFlipsFor(ground, applyMods(original, without), o.stationId, nowMs, cfg);
        const pct = (v: number) => `${(Math.max(0, Math.min(MAXV, v)) / MAXV) * 100}%`;
        return (
          <div key={o.stationId} className={`panel2 p-3 ${m.removed ? 'opacity-60' : ''}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{label(o)}</span>
                  <span className="chip muted">{o.sensorClass}</span>
                  <ProvBadge p={isMod(m) ? 'simulated' : o.provenance} modified={isMod(m)} />
                </div>
                <div className="muted mt-1 text-xs">
                  {used ? <>
                    {fmt(used.distKm, 1)} km · {fmtAge(used.ageMin)} old
                    {used.overdue && <span style={{ color: 'var(--abstain)' }}> · overdue (usual gap {fmt(o.cadenceMin)} min)</span>}
                    {!used.overdue && o.cadenceMin != null && <> · reports about every {fmt(o.cadenceMin)} min</>}
                    {o.cadenceMin == null && <> · reporting cadence unknown</>}
                  </> : m.removed ? 'sensor failed (what-if)' : 'not used'}
                </div>
              </div>
              <div className="flex items-center gap-3">
                {used && <div className="w-24" title={`Weight in the combined estimate: ${(used.weight * 100).toFixed(0)}%`}>
                  <div className="muted text-[10px]">weight {(used.weight * 100).toFixed(0)}%</div>
                  <div className="h-1.5 rounded bg-black/30"><div className="h-1.5 rounded" style={{ width: `${used.weight * 100}%`, background: 'var(--accent)' }} /></div>
                </div>}
                <div className="text-right"><div className="text-xl font-semibold tabular-nums">{fmt(current)}</div><div className="muted text-[10px]">µg/m³</div></div>
                <button onClick={() => set(o.stationId, { removed: !m.removed })} className="chip hover:bg-white/5" aria-pressed={m.removed}>{m.removed ? 'Restore' : 'Fail sensor'}</button>
              </div>
            </div>
            {!m.removed && (
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <label className="block text-xs">
                  <span className="muted">Reading</span>
                  <div className="relative pt-3">
                    {marks.map((f) => (
                      <div key={f.direction} className="absolute top-0 -translate-x-1/2" style={{ left: pct(f.toValue) }} title={`Flips to ${f.newVerdict} at ${fmt(f.toValue, 1)} µg/m³ (${f.direction === 'up' ? '+' : '−'}${fmt(f.delta, 1)})`}>
                        <div className="h-3 w-0.5" style={{ background: 'var(--abstain)' }} />
                      </div>
                    ))}
                    <input type="range" min={0} max={MAXV} step={1} value={current} onChange={(e) => set(o.stationId, { value: Number(e.target.value) })} aria-label={`${label(o)} reading`} />
                  </div>
                  <span className="muted text-[10px]">▮ amber ticks = where this reading flips the verdict{marks.length === 0 ? ' (none in range)' : ''}</span>
                </label>
                <label className="block text-xs">
                  <span className="muted">Extra age (no new report): +{fmtAge(m.extraAge)}</span>
                  <input type="range" min={0} max={cfg.maxAgeMin} step={5} value={m.extraAge} onChange={(e) => set(o.stationId, { extraAge: Number(e.target.value) })} aria-label={`${label(o)} additional age`} className="mt-3" />
                  <span className="muted text-[10px]">Beyond {Math.round(cfg.maxAgeMin / 60)} h total age the reading is discarded.</span>
                </label>
              </div>
            )}
            {isMod(m) && <button onClick={() => setMods({ ...mods, [o.stationId]: NO_MOD })} className="muted mt-2 text-xs underline">reset this station{originalById.get(o.stationId) ? ` (was ${fmt(originalById.get(o.stationId)!.value)})` : ''}</button>}
          </div>
        );
      })}
    </div>
  );
}

export function NotUsed({ ev }: { ev: Evaluation }) {
  const REASON: Record<string, string> = { stale: 'too old', too_far: 'too far', invalid_value: 'invalid value', future_timestamp: 'timestamp in the future', superseded: 'superseded by a newer reading' };
  if (!ev.estimate.excluded.length) return null;
  return (
    <div className="mt-4">
      <div className="muted mb-1 text-xs font-medium">Not used (and why)</div>
      <ul className="space-y-1 text-xs">
        {ev.estimate.excluded.map((x, i) => (
          <li key={i} className="muted flex justify-between gap-2 border-b border-white/5 pb-1">
            <span>{label(x.obs)} · {fmt(x.obs.value)} µg/m³ · {fmt(x.distKm, 1)} km · {fmtAge(Math.max(0, x.ageMin))}</span>
            <span style={{ color: 'var(--abstain)' }}>{REASON[x.reason] ?? x.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
