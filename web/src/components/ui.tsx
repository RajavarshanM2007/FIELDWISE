import type { Observation, Verdict } from '@fieldwise/engine';

export const VERDICT_STYLE: Record<Verdict, { color: string; icon: string; label: string; sub: string }> = {
  GO: { color: 'var(--go)', icon: '✓', label: 'GO', sub: 'Evidence supports practising outdoors' },
  'NO-GO': { color: 'var(--nogo)', icon: '✕', label: 'NO-GO', sub: 'Evidence supports staying off the ground' },
  ABSTAIN: { color: 'var(--abstain)', icon: '?', label: 'ABSTAIN', sub: 'Evidence is not strong enough to call it' },
};

export function VerdictChip({ v, small }: { v: Verdict; small?: boolean }) {
  const s = VERDICT_STYLE[v];
  return (
    <span className="chip" style={{ color: s.color, borderColor: s.color, fontSize: small ? '.68rem' : '.8rem' }}>
      <span aria-hidden>{s.icon}</span>{s.label}
    </span>
  );
}

const PROV: Record<Observation['provenance'], { label: string; color: string; hint: string }> = {
  measured: { label: 'MEASURED', color: 'var(--go)', hint: 'Live measurement from a real station' },
  replay: { label: 'HISTORICAL', color: '#38bdf8', hint: 'Real historical measurement replayed — not live' },
  simulated: { label: 'SIMULATED', color: 'var(--sim)', hint: 'Synthetic or what-if data — not a real measurement' },
};
export function ProvBadge({ p, modified }: { p: Observation['provenance']; modified?: boolean }) {
  const s = PROV[p];
  return <span className="chip" title={s.hint + (modified ? ' (edited in the stress lab)' : '')} style={{ color: s.color, borderColor: s.color }}>{s.label}{modified ? ' · EDITED' : ''}</span>;
}

export function Section({ title, hint, children, right }: { title: string; hint?: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="panel p-5">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div><h2 className="text-base font-semibold tracking-tight">{title}</h2>{hint && <p className="muted mt-0.5 text-xs">{hint}</p>}</div>
        {right}
      </div>
      {children}
    </section>
  );
}

export const label = (o: { name?: string; stationId: string }) => o.name ?? o.stationId;

export type BadgeKind = 'LIVE' | 'STALE' | 'HISTORICAL' | 'VALIDATED' | 'SIMULATED' | 'NO DATA';
const BADGE: Record<BadgeKind, string> = { LIVE: 'var(--go)', STALE: 'var(--abstain)', HISTORICAL: '#38bdf8', VALIDATED: '#60a5fa', SIMULATED: 'var(--sim)', 'NO DATA': 'var(--muted)' };
/** State badge. LIVE is only ever shown when a local observation is genuinely fresh (see liveStatus in the engine). */
export function ModeBadge({ kind, text }: { kind: BadgeKind; text?: string }) {
  return <span className="chip" style={{ color: BADGE[kind], borderColor: BADGE[kind] }} title={text}>{kind}{text ? ` · ${text}` : ''}</span>;
}
