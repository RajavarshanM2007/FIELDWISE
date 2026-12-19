import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { evaluate, flipAnalysis, valueOfInformation } from '@fieldwise/engine';
import type { Config, Observation } from '@fieldwise/engine';
import { applyMods, isMod } from '../lib/data';
import type { GroundData, Mod } from '../lib/data';
import { explain, flipSentence, fmt } from '../lib/explain';
import { Chapter, Disclosure, ModeBadge, ProvBadge, StateGlyph, Tabs, VERDICT_STYLE, VerdictChip } from './ui';
import type { BadgeKind } from './ui';
import EvidenceTable from './EvidenceTable';
import { RangeBar } from './RangeBar';
import { NotUsed, StressLab } from './StressLab';
import { FlipPanel, StationMap, VoiPanel } from './Panels';

export interface ModeBadgeSpec { kind: BadgeKind; text?: string }

/**
 * The shared decision workbench, laid out as chapters:
 *   A decision · B estimate against the line · C timeline (replay only) · D sensor evidence · E flip analysis · F value of information · G data & methodology.
 * Every mode feeds it a different set of REAL or SIMULATED observations; the engine and the views are identical across modes.
 */
export default function Analysis({ grounds, modeKey, cfg, badge, banner, above, below, resetKey, belowTitle, belowOpen, aboveTitle, footer }: {
  grounds: GroundData[]; modeKey: string; cfg: Config; badge: ModeBadgeSpec;
  banner?: React.ReactNode; above?: React.ReactNode; below?: React.ReactNode;
  belowTitle?: string; belowOpen?: boolean; aboveTitle?: string; footer?: React.ReactNode;
  /** when this changes, any what-if edits are cleared (e.g. when replay time moves) */ resetKey?: string | number;
}) {
  const [evTab, setEvTab] = useState<'readings' | 'lab' | 'map'>('readings');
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
  const est = ev.estimate;
  const stat = (k: string, v: string, sub?: string) => (
    <div><div className="eyebrow !text-[.62rem]" style={{ color: 'var(--faint)' }}>{k}</div><div className="serif tnum mt-1 text-2xl">{v}</div>{sub && <div className="muted text-xs">{sub}</div>}</div>
  );

  return (
    <>
      {banner}
      {grounds.length > 1 && (
        <nav className="mt-8 grid gap-3 sm:grid-cols-3" aria-label="Grounds">
          {summaries.map(({ d, e }) => (
            <button key={d.ground.id} onClick={() => setSel(d.ground.id)} aria-current={sel === d.ground.id} className="panel2 p-4 text-left"
              style={sel === d.ground.id ? { borderColor: 'var(--accent)', background: 'rgba(143,211,244,.08)' } : undefined}>
              <div className="flex items-center justify-between gap-2"><span className="serif text-base">{d.ground.name}</span><VerdictChip v={e.decision.verdict} small /></div>
              <p className="muted mt-1 text-xs">{d.title ?? `${e.estimate.used.length} station(s) used`}</p>
              {d.story && <p className="muted mt-0.5 text-[11px]">{d.story}</p>}
            </button>
          ))}
        </nav>
      )}

      <Chapter no="A" title="The decision" hint={cur.ground.name} id="decision">
        <div key={verdict} className="decision pop" style={{ ['--c' as string]: style.color }} aria-live="polite">
          <div className="relative z-10 flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-4 sm:gap-6">
              <StateGlyph v={verdict} className="h-14 w-14 shrink-0 sm:h-20 sm:w-20" />
              <div><div className="verdict-word">{style.label}</div><div className="muted mt-2 text-sm">{style.sub}</div></div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ModeBadge kind={badge.kind} text={badge.text} />
              {anyMod && <ProvBadge p="simulated" modified />}
              {!cfg.calibrated && <span className="chip muted" title="Model parameters are defaults, not fitted to this location.">uncalibrated defaults</span>}
            </div>
          </div>
          <p className="serif relative z-10 mt-6 max-w-3xl text-xl leading-snug sm:text-2xl">{text.headline}</p>
          {text.because.length > 0 && <ul className="muted relative z-10 mt-3 max-w-3xl list-disc space-y-0.5 pl-5 text-sm">{text.because.map((b) => <li key={b}>{b}</li>)}</ul>}
          {flipSentence(flip, nameOf) && <p className="relative z-10 mt-4 max-w-3xl text-sm"><span className="muted">Most fragile point · </span>{flipSentence(flip, nameOf)}</p>}
          <p className="muted relative z-10 mt-5 max-w-3xl text-[11.5px]">A comparison of estimated PM2.5 with a line you choose. Not medical advice or a safety determination. The interval is model-based; its real coverage is only known from validation — see the Chennai tab.</p>
        </div>
      </Chapter>

      <Chapter no="B" title="PM2.5 against your line" hint="Each dot is a station reading with its own error whisker. The shaded band is the combined range; the dashed line is your threshold. GO needs the whole band below it, NO-GO needs it all above.">
        <div className="panel p-5 sm:p-7">
          <div className="grid grid-cols-2 gap-6 pb-5 sm:grid-cols-4">
            {stat('Estimate', est.mean != null ? `${fmt(est.mean)} µg/m³` : '—')}
            {stat('Range', est.lo != null ? `${fmt(est.lo)} – ${fmt(est.hi)}` : '—', 'model-based interval')}
            {stat('Your line', `${cfg.threshold} µg/m³`, ev.decision.margin == null ? 'no margin without a range' : ev.decision.margin < 0 ? `range overlaps the line by ${fmt(-ev.decision.margin, 1)}` : `range clears the line by ${fmt(ev.decision.margin, 1)}`)}
            {stat('Disagreement', `×${fmt(est.inflation, 1)}`, est.inflation > 1 ? 'interval widened' : 'readings agree')}
          </div>
          <RangeBar est={est} cfg={cfg} verdict={verdict} />
        </div>
      </Chapter>

      {above && <Chapter no="C" title={aboveTitle ?? 'Time travel'} hint="Scrub the real record. At each moment the engine sees only what had been reported by then.">{above}</Chapter>}

      <Chapter no="D" title="Sensor evidence" hint="Why each sensor does or does not count. Edit, age or fail sensors in the stress lab — the decision recomputes with the same engine, and edited readings are relabelled SIMULATED."
        right={anyMod ? <button onClick={() => setMods({})} className="chip" style={{ color: 'var(--accent)' }}>Reset edits</button> : undefined}>
        <div className="panel p-5 sm:p-7">
          <Tabs label="Evidence views" value={evTab} onChange={setEvTab} tabs={[{ id: 'readings', label: 'Readings & weights' }, { id: 'lab', label: 'Stress lab' }, { id: 'map', label: 'Map' }]} />
          {evTab === 'readings' && <div className="fade-in" key="r"><EvidenceTable est={est} cfg={cfg} /></div>}
          {evTab === 'lab' && (
            <div className="fade-in" key="l">
              <div className="mb-4 flex flex-wrap gap-2">
                <button className="tl-btn" onClick={() => quick('fail')}>Fail the nearest sensor</button>
                <button className="tl-btn" onClick={() => quick('stale')}>Everything goes stale (+2 h)</button>
                <button className="tl-btn" onClick={() => quick('conflict')}>Inject a conflicting reading</button>
              </div>
              <StressLab ground={cur.ground} original={cur.observations} mods={mods} setMods={setMods} ev={ev} cfg={cfg} nowMs={cur.nowMs} />
              {cur.observations.length === 0 && <p className="muted text-sm">No observations are available for this ground in this mode{cur.loadError ? ` (${cur.loadError})` : ''}.</p>}
              <NotUsed ev={ev} />
            </div>
          )}
          {evTab === 'map' && <div className="fade-in mx-auto max-w-xl" key="m"><StationMap ground={cur.ground} est={est} cfg={cfg} /><p className="muted mt-2 text-center text-[11px]">Bubble size = weight · amber = older than 3 h · faded = not used</p></div>}
        </div>
      </Chapter>

      <Chapter no="E" title="Flip analysis" hint="How fragile is this decision, and what is the smallest change that would reverse it?">
        <div className="panel p-5 sm:p-7"><FlipPanel flip={flip} est={est} nowMs={cur.nowMs} cfg={cfg} /></div>
      </Chapter>

      <Chapter no="F" title="Value of information" hint="If you could take one more measurement, which would help most? Computed under the model's own assumptions — not a probability of safety.">
        <div className="panel p-5 sm:p-7"><VoiPanel voi={voi} baseVerdict={verdict} /></div>
      </Chapter>

      {below && (
        <Chapter no="G" title="Data and methodology" hint="Where the numbers come from, how they were cleaned, and what they cannot tell you.">
          <Disclosure title={belowTitle ?? 'Show the data and quality-control details'} defaultOpen={belowOpen}><div className="space-y-5">{below}</div></Disclosure>
        </Chapter>
      )}
      {footer}
      <footer className="muted mt-14 text-center text-[11px]">Mean {fmt(est.mean)} · conflict ×{fmt(est.inflation, 1)} · an estimate compares PM2.5 with a threshold, nothing more</footer>
    </>
  );
}
