import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { evaluate, flipAnalysis, valueOfInformation } from '@fieldwise/engine';
import type { Config, Observation } from '@fieldwise/engine';
import { applyMods, isMod } from '../lib/data';
import type { GroundData, Mod } from '../lib/data';
import { explain, flipSentence, fmt } from '../lib/explain';
import { ModeBadge, ProvBadge, Section, VERDICT_STYLE, VerdictChip } from './ui';
import type { BadgeKind } from './ui';
import { RangeBar } from './RangeBar';
import { NotUsed, StressLab } from './StressLab';
import { FlipPanel, StationMap, VoiPanel } from './Panels';

export interface ModeBadgeSpec { kind: BadgeKind; text?: string }

/**
 * The shared decision workbench: verdict + explanation, interactive stress lab, flip analysis, value of information, station map.
 * Every mode feeds it a different set of REAL or SIMULATED observations; the engine and the views are identical across modes.
 */
export default function Analysis({ grounds, modeKey, cfg, badge, banner, above, below, resetKey }: {
  grounds: GroundData[]; modeKey: string; cfg: Config; badge: ModeBadgeSpec;
  banner?: React.ReactNode; above?: React.ReactNode; below?: React.ReactNode;
  /** when this changes, any what-if edits are cleared (e.g. when replay time moves) */ resetKey?: string | number;
}) {
  const [sel, setSel] = useState(grounds[0]?.ground.id ?? '');
  const [allMods, setAllMods] = useState<Record<string, Record<string, Mod>>>({});
  useEffect(() => { if (!grounds.find((g) => g.ground.id === sel)) setSel(grounds[0]?.ground.id ?? ''); }, [grounds, sel]);
  useEffect(() => { setAllMods({}); }, [resetKey]);

  const cur = grounds.find((d) => d.ground.id === sel) ?? grounds[0];
  const key = `${modeKey}:${cur?.ground.id}`;
  const mods = allMods[key] ?? {};
  const setMods = (m: Record<string, Mod>) => setAllMods((a) => ({ ...a, [key]: m }));

  const scenarioObs: Observation[] = useMemo(() => (cur ? applyMods(cur.observations, mods) : []), [cur, mods]);
  const ev = useMemo(() => (cur ? evaluate(cur.ground, scenarioObs, cur.nowMs, cfg) : null), [cur, scenarioObs, cfg]);
  const deferred = useDeferredValue(scenarioObs); // heavy analyses lag a frame behind slider drags; the verdict itself is instant
  const flip = useMemo(() => (cur ? flipAnalysis(cur.ground, deferred, cur.nowMs, cfg) : null), [cur, deferred, cfg]);
  const voi = useMemo(() => (cur ? valueOfInformation(cur.ground, deferred, cur.nowMs, cfg) : []), [cur, deferred, cfg]);
  const anyMod = Object.values(mods).some(isMod);
  const summaries = useMemo(() => grounds.map((d) => ({ d, e: evaluate(d.ground, d.observations, d.nowMs, cfg) })), [grounds, cfg]);

  const quick = (kind: 'fail' | 'stale' | 'conflict') => {
    if (!cur || !ev || !ev.estimate.used.length) return;
    const used = ev.estimate.used;
    const nearest = [...used].sort((a, b) => a.distKm - b.distKm)[0].obs;
    if (kind === 'fail') setMods({ ...mods, [nearest.stationId]: { value: null, extraAge: 0, removed: true } });
    if (kind === 'stale') setMods(Object.fromEntries(used.map((u) => [u.obs.stationId, { value: null, extraAge: Math.max(0, Math.min(120, cfg.maxAgeMin - 1 - Math.floor(u.ageMin))), removed: false }])));
    if (kind === 'conflict') setMods({ ...mods, [nearest.stationId]: { value: Math.min(220, Math.round(nearest.value * 2.4 + 10)), extraAge: 0, removed: false } });
  };

  if (!cur || !ev || !flip) return <p className="muted mt-6 text-center">No ground to analyse.</p>;
  const verdict = ev.decision.verdict;
  const style = VERDICT_STYLE[verdict];
  const text = explain(ev, cfg);
  const nameOf = (id: string) => scenarioObs.find((o) => o.stationId === id)?.name ?? id;

  return (
    <>
      {banner}
      {grounds.length > 1 && (
        <nav className="mt-5 grid gap-3 sm:grid-cols-3" aria-label="Grounds">
          {summaries.map(({ d, e }) => (
            <button key={d.ground.id} onClick={() => setSel(d.ground.id)} aria-current={sel === d.ground.id}
              className="panel p-4 text-left transition hover:brightness-125" style={sel === d.ground.id ? { borderColor: 'var(--accent)' } : undefined}>
              <div className="flex items-center justify-between gap-2"><span className="font-medium">{d.ground.name}</span><VerdictChip v={e.decision.verdict} small /></div>
              <p className="muted mt-1 text-xs">{d.title ?? `${e.estimate.used.length} station(s) used`}</p>
              {d.story && <p className="muted mt-0.5 text-[11px]">{d.story}</p>}
            </button>
          ))}
        </nav>
      )}
      {above}
      <main className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-5">
          <section className="panel p-5" aria-live="polite" style={{ borderColor: style.color }}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-center gap-4">
                <div key={verdict} className="pop verdict-tile grid h-20 w-20 place-items-center rounded-2xl text-4xl font-black" style={{ ['--g' as string]: style.color, background: `${style.color}22`, color: style.color, border: `2px solid ${style.color}` }} aria-hidden>{style.icon}</div>
                <div>
                  <div className="text-3xl font-black tracking-tight" style={{ color: style.color }}>{style.label}</div>
                  <div className="muted text-sm">{style.sub}</div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <ModeBadge kind={badge.kind} text={badge.text} />
                {anyMod && <ProvBadge p="simulated" modified />}
                {!cfg.calibrated && <span className="chip muted" title="Model parameters are defaults, not fitted to this location.">uncalibrated defaults</span>}
              </div>
            </div>
            <p className="mt-4 text-base font-medium">{text.headline}</p>
            {text.because.length > 0 && <ul className="muted mt-1 list-disc pl-5 text-sm">{text.because.map((b) => <li key={b}>{b}</li>)}</ul>}
            <div className="mt-3"><RangeBar est={ev.estimate} cfg={cfg} verdict={verdict} /></div>
            {flipSentence(flip, nameOf) && <p className="mt-1 text-sm"><span className="muted">Most fragile point: </span>{flipSentence(flip, nameOf)}</p>}
            <p className="muted mt-3 text-[11px]">A comparison of estimated PM2.5 with a line you choose. Not medical advice or a safety determination. The interval is model-based; its real coverage is only known from validation — see the Chennai tab.</p>
          </section>

          <Section title="Evidence & stress lab" hint="Every row is a real input to the engine. Edit readings, age them, or fail sensors — the decision recomputes instantly with the same engine."
            right={anyMod ? <button onClick={() => setMods({})} className="chip hover:bg-white/5">Reset all</button> : undefined}>
            <div className="mb-3 flex flex-wrap gap-2">
              <button className="chip hover:bg-white/5" onClick={() => quick('fail')}>⚡ Fail nearest sensor</button>
              <button className="chip hover:bg-white/5" onClick={() => quick('stale')}>⏳ Everything goes stale (+2 h)</button>
              <button className="chip hover:bg-white/5" onClick={() => quick('conflict')}>⚔ Inject a conflicting reading</button>
            </div>
            <StressLab ground={cur.ground} original={cur.observations} mods={mods} setMods={setMods} ev={ev} cfg={cfg} nowMs={cur.nowMs} />
            {cur.observations.length === 0 && <p className="muted text-sm">No observations are available for this ground in this mode{cur.loadError ? ` (${cur.loadError})` : ''}.</p>}
            <NotUsed ev={ev} />
          </Section>
          {below}
        </div>

        <aside className="space-y-5">
          <Section title="Flip analysis" hint="How fragile is this decision, and what reverses it?"><FlipPanel flip={flip} est={ev.estimate} nowMs={cur.nowMs} cfg={cfg} /></Section>
          <Section title="Value of information" hint="What one extra measurement would settle it?"><VoiPanel voi={voi} baseVerdict={verdict} /></Section>
          <Section title="Where the evidence is"><StationMap ground={cur.ground} est={ev.estimate} cfg={cfg} /><p className="muted mt-2 text-center text-[11px]">Bubble size = weight · amber = older than 3 h · faded = not used</p></Section>
        </aside>
      </main>
      <footer className="muted mt-8 text-center text-[11px]">Mean {fmt(ev.estimate.mean)} · conflict ×{fmt(ev.estimate.inflation, 1)}</footer>
    </>
  );
}
