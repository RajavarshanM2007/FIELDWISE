import { useState } from 'react';
import type { Observation, Verdict } from '@fieldwise/engine';

export const VERDICT_STYLE: Record<Verdict, { color: string; icon: string; label: string; sub: string }> = {
  GO: { color: 'var(--go)', icon: '✓', label: 'GO', sub: 'The evidence supports practising outdoors' },
  'NO-GO': { color: 'var(--nogo)', icon: '✕', label: 'NO-GO', sub: 'The evidence supports staying off the ground' },
  ABSTAIN: { color: 'var(--abstain)', icon: '?', label: 'ABSTAIN', sub: 'The evidence is not strong enough to call it' },
};

/** Distinct glyphs per state (not just colour): a check, a bar, and an open question. */
export function StateGlyph({ v, className }: { v: Verdict; className?: string }) {
  const c = VERDICT_STYLE[v].color;
  return (
    <svg viewBox="0 0 40 40" className={className} fill="none" stroke={c} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="20" cy="20" r="17" opacity=".45" />
      {v === 'GO' && <path d="M12 21 l6 6 l11 -13" />}
      {v === 'NO-GO' && <path d="M13 13 l14 14 M27 13 l-14 14" />}
      {v === 'ABSTAIN' && <><path d="M15.5 16 a4.7 4.7 0 1 1 6.6 4.3 c-1.4 .7 -2.1 1.5 -2.1 3" /><circle cx="20" cy="28.5" r=".6" fill={c} /></>}
    </svg>
  );
}

export function VerdictChip({ v, small }: { v: Verdict; small?: boolean }) {
  const s = VERDICT_STYLE[v];
  return (
    <span className="chip" style={{ color: s.color, fontSize: small ? '.68rem' : '.8rem' }}>
      <span aria-hidden>{s.icon}</span>{s.label}
    </span>
  );
}

const PROV: Record<Observation['provenance'], { label: string; color: string; hint: string }> = {
  measured: { label: 'MEASURED', color: 'var(--go)', hint: 'Live measurement from a real station' },
  replay: { label: 'HISTORICAL', color: 'var(--hist)', hint: 'Real historical measurement replayed — not live' },
  simulated: { label: 'SIMULATED', color: 'var(--sim)', hint: 'Synthetic or what-if data — not a real measurement' },
};
export function ProvBadge({ p, modified }: { p: Observation['provenance']; modified?: boolean }) {
  const s = PROV[p];
  return <span className="chip" title={s.hint + (modified ? ' (edited in the stress lab)' : '')} style={{ color: s.color }}>{s.label}{modified ? ' · EDITED' : ''}</span>;
}

/** Compact titled block (used inside chapters and for secondary material). */
export function Section({ title, hint, children, right }: { title: string; hint?: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="panel p-5 sm:p-6">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div><h3 className="serif text-xl">{title}</h3>{hint && <p className="muted mt-1 max-w-2xl text-[13px]">{hint}</p>}</div>
        {right}
      </div>
      {children}
    </section>
  );
}

/** A numbered chapter of the page: A decision · B estimate · C timeline · D evidence · E flip · F value of information · G methodology. */
export function Chapter({ no, title, hint, children, right, id }: { no: string; title: string; hint?: string; children: React.ReactNode; right?: React.ReactNode; id?: string }) {
  return (
    <section className="chapter fade-in" id={id} aria-labelledby={`${id ?? no}-h`}>
      <header>
        <span className="no" aria-hidden>{no}</span>
        <div className="min-w-0 flex-1"><h2 id={`${id ?? no}-h`}>{title}</h2>{hint && <p className="hint">{hint}</p>}</div>
        {right}
      </header>
      {children}
    </section>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((t) => <button key={t.id} role="tab" aria-selected={value === t.id} className="tab" onClick={() => onChange(t.id)}>{t.label}</button>)}
    </div>
  );
}

/** Progressive disclosure for methodology: closed by default, never removes the content. */
export function Disclosure({ title, children, defaultOpen }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <details open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)} className="panel">
      <summary className="flex items-center justify-between gap-3 px-5 py-4 sm:px-6">
        <span className="serif text-lg">{title}</span>
        <span className="muted text-xs" aria-hidden>{open ? 'Hide −' : 'Show +'}</span>
      </summary>
      <div className="px-5 pb-6 sm:px-6">{children}</div>
    </details>
  );
}

export const label = (o: { name?: string; stationId: string }) => o.name ?? o.stationId;

export type BadgeKind = 'LIVE' | 'STALE' | 'HISTORICAL' | 'VALIDATED' | 'SIMULATED' | 'NO DATA';
const BADGE: Record<BadgeKind, string> = { LIVE: 'var(--go)', STALE: 'var(--abstain)', HISTORICAL: 'var(--hist)', VALIDATED: 'var(--accent)', SIMULATED: 'var(--sim)', 'NO DATA': 'var(--muted)' };
/** State badge. LIVE is only ever shown when a local observation is genuinely fresh (see liveStatus in the engine). */
export function ModeBadge({ kind, text }: { kind: BadgeKind; text?: string }) {
  return (
    <span className="chip" style={{ color: BADGE[kind] }} title={text}>
      {kind === 'LIVE' && <span className="pulse-dot" aria-hidden />}{kind}{text ? ` · ${text}` : ''}
    </span>
  );
}
