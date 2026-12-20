import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { evidenceAt, liveStatus, localEvidence, verdictTimeline, withConfig } from '@fieldwise/engine';
import type { Config, LiveGroundSnapshot, LiveSnapshot, ReplayDataset } from '@fieldwise/engine';
import type { ApiRuntime } from './lib/data';
import { API_URL, loadApiGround, loadChennaiValidation, loadLiveSnapshot, loadReplay, simulatedGrounds } from './lib/data';
import type { GroundData } from './lib/data';
import { fmtAge } from './lib/explain';
import { Chapter, ModeBadge, Section, StateGlyph, Tabs, VERDICT_STYLE } from './components/ui';
import Atmosphere from './components/Atmosphere';
import Analysis from './components/Analysis';
import ChennaiValidation from './components/ChennaiValidation';
import { RegionalContext } from './components/Regional';
import ReplayControls from './components/ReplayControls';

type ModeId = 'vellore-live' | 'vellore-replay' | 'chennai' | 'simulated';
const MODES: { id: ModeId; label: string }[] = [
  { id: 'vellore-live', label: 'Vellore Campus — Live Evidence' },
  { id: 'vellore-replay', label: 'Vellore 2025 — Historical Replay' },
  { id: 'chennai', label: 'Chennai — External Validation / Live Demo' },
  { id: 'simulated', label: 'Simulated Stress Lab' },
];
const H = 3_600_000;

export default function App() {
  const [mode, setMode] = useState<ModeId>(() => {
    const m = new URLSearchParams(location.search).get('mode') as ModeId;
    return MODES.some((x) => x.id === m) ? m : 'vellore-live';
  });
  const [threshold, setThreshold] = useState(60);
  const [thresholdText, setThresholdText] = useState('60');
  const onThresholdInput = (raw: string) => {
    setThresholdText(raw);
    const n = Number(raw);
    if (raw.trim() !== '' && Number.isFinite(n) && n >= 5 && n <= 300) setThreshold(n);
  };
  const commitThreshold = () => {
    const n = Number(thresholdText);
    const v = thresholdText.trim() === '' || !Number.isFinite(n) ? threshold : Math.max(5, Math.min(300, n));
    setThreshold(v);
    setThresholdText(String(v));
  };
  const cfg = useMemo(() => withConfig({ threshold }), [threshold]);
  const pick = (m: ModeId) => { setMode(m); const u = new URL(location.href); u.searchParams.set('mode', m); history.replaceState(null, '', u); };

  return (
    <>
      <Atmosphere />
      <div className="mx-auto max-w-6xl px-5 pb-20 sm:px-8">
        <header className="flex items-center justify-between gap-4 py-6">
          <div className="flex items-center gap-3">
            <LogoMark />
            <div className="leading-tight"><div className="serif text-xl tracking-[.04em]">FIELDWISE</div><div className="muted text-[11px] tracking-[.18em] uppercase">Clear Air Window</div></div>
          </div>
          <label className="flex items-center gap-3 text-xs">
            <span className="muted hidden sm:inline">Your PM2.5 line</span>
            <span className="panel2 flex items-center gap-2 px-3 py-1.5">
              <input type="number" min={5} max={300} value={thresholdText} onChange={(e) => onThresholdInput(e.target.value)} onBlur={commitThreshold} onKeyDown={(e) => { if (e.key === 'Enter') commitThreshold(); }} className="tnum w-14 bg-transparent text-right text-base" aria-label="PM2.5 threshold in micrograms per cubic metre" />
              <span className="muted">µg/m³</span>
            </span>
          </label>
        </header>

        <section className="pb-10 pt-4 sm:pt-8" aria-label="What FIELDWISE does">
          <div className="eyebrow fade-in">Evidence-first outdoor decision support</div>
          <h1 className="hero-title fade-in mt-5 max-w-4xl">Don’t just trust the air-quality number. <em>Trust the evidence behind it.</em></h1>
          <p className="muted fade-in mt-6 max-w-2xl text-base sm:text-lg">Air-quality apps show one figure — from a station that may be miles away, hours old, or contradicted by its neighbours. FIELDWISE weighs that evidence, says how fragile the call is, and abstains when it is not good enough.</p>
          <p className="question fade-in mt-10">Is the evidence good enough to act on?</p>
          <div className="mt-5 grid gap-px overflow-hidden rounded-lg sm:grid-cols-3" style={{ background: 'var(--line)' }}>
            {(['GO', 'NO-GO', 'ABSTAIN'] as const).map((v, i) => (
              <div key={v} className="state fade-in" style={{ ['--c' as string]: VERDICT_STYLE[v].color, background: 'rgba(8,16,34,.78)', animationDelay: `${i * 90}ms` }}>
                <StateGlyph v={v} className="glyph" />
                <div className="word">{v}</div>
                <p className="muted mt-1 text-[13px]">{{ GO: 'The whole range of plausible PM2.5 sits below your line.', 'NO-GO': 'The whole range sits above it.', ABSTAIN: 'The range straddles the line, or the evidence is too thin, stale or far away to say.' }[v]}</p>
              </div>
            ))}
          </div>
        </section>

        <nav className="modes" aria-label="Data mode" role="tablist">
          {MODES.map((m, i) => (
            <button key={m.id} role="tab" aria-selected={mode === m.id} onClick={() => pick(m.id)} className="mode">
              <span className="n">0{i + 1}</span>
              <span className="t">{m.label.split(' — ')[0]}</span>
              <span className="s">{m.label.split(' — ')[1] ?? ''}</span>
            </button>
          ))}
        </nav>

        <div key={mode} className="fade-in">
          {mode === 'vellore-live' && <LiveMode key="v" groundId="VLR" cfg={cfg} vellore />}
          {mode === 'vellore-replay' && <ReplayMode cfg={cfg} />}
          {mode === 'chennai' && <ChennaiMode cfg={cfg} />}
          {mode === 'simulated' && <SimulatedMode cfg={cfg} />}
        </div>
        <p className="muted mt-20 text-center text-[11px]">FIELDWISE · built for WeMakeDevs × AWS Winter Hacks 2026 · compares estimated PM2.5 with a line you choose; not medical advice.</p>
      </div>
    </>
  );
}

function LogoMark() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden>
      <circle cx="20" cy="20" r="18.5" stroke="var(--accent)" strokeWidth="1.2" opacity=".7" />
      <rect x="9" y="22" width="22" height="5" rx="2.5" fill="var(--accent)" opacity=".35" />
      <rect x="14" y="22" width="12" height="5" rx="2.5" fill="var(--accent)" />
      <line x1="23" y1="9" x2="23" y2="31" stroke="#eef4fb" strokeWidth="1.4" strokeDasharray="2.5 2.5" />
      <circle cx="17" cy="14" r="1.6" fill="#eef4fb" /><circle cx="29" cy="15.5" r="1" fill="#eef4fb" opacity=".6" /><circle cx="12" cy="17.5" r="1" fill="#eef4fb" opacity=".6" />
    </svg>
  );
}

function Note({ children, tone = 'muted' }: { children: React.ReactNode; tone?: 'muted' | 'warn' | 'sim' | 'info' }) {
  const c = { muted: 'var(--line)', warn: 'var(--abstain)', sim: 'var(--sim)', info: 'var(--hist)' }[tone];
  return <div className="mt-5 max-w-4xl py-1 pl-4 text-[13px] leading-relaxed" style={{ borderLeft: `2px solid ${c}`, color: 'rgba(238,244,251,.82)' }} role="note">{children}</div>;
}
const Missing = ({ what, cmd }: { what: string; cmd: string }) => (
  <div className="panel mt-8 p-6 text-sm"><b>{what} has not been built yet.</b><p className="muted mt-1">Nothing is shown rather than anything invented. Build it from real OpenAQ data with <code>{cmd}</code> (needs <code>OPENAQ_API_KEY</code>), then reload.</p></div>
);

// ---------------------------------------------------------------- 4. simulated
function SimulatedMode({ cfg }: { cfg: Config }) {
  const grounds = useMemo(() => simulatedGrounds(), []);
  return (
    <Analysis grounds={grounds} modeKey="sim" cfg={cfg} badge={{ kind: 'SIMULATED' }}
      banner={<Note tone="sim"><b>SIMULATED DATA.</b> These three grounds and their readings are synthetic stress-test scenarios generated by the app — not real measurements. Use them to explore how the engine behaves under stale, distant and conflicting evidence.</Note>} />
  );
}

// ---------------------------------------------------------------- 2. replay
function ReplayMode({ cfg }: { cfg: Config }) {
  const [ds, setDs] = useState<ReplayDataset | null | undefined>(undefined);
  const [err, setErr] = useState<string | null>(null);
  const [t, setT] = useState(0);
  useEffect(() => { loadReplay().then((r) => { setDs(r.data); setErr(r.error); }); }, []);
  const deferredCfg = useDeferredValue(cfg);
  const timeline = useMemo(() => {
    if (!ds) return [];
    const all = Object.values(ds.series).flat().map((p) => p[0]);
    if (!all.length) return [];
    return verdictTimeline(ds, Math.ceil(Math.min(...all) / H) * H, Math.floor(Math.max(...all) / H) * H, H, deferredCfg);
  }, [ds, deferredCfg]);
  useEffect(() => { if (timeline.length && !t) setT((timeline.find((e) => e.nUsed >= 2) ?? timeline[Math.floor(timeline.length / 2)]).t); }, [timeline, t]);

  if (ds === undefined) return <p className="muted mt-10 text-center">Loading replay…</p>;
  if (!ds) return <Missing what="The Vellore 2025 replay dataset" cmd="npm run data:replay" />;
  if (err) return <Note tone="warn">{err}</Note>;
  const g: GroundData = { ground: { id: ds.meta.ground.id, name: ds.meta.ground.name, lat: ds.meta.ground.lat, lon: ds.meta.ground.lon }, observations: evidenceAt(ds, t), nowMs: t };
  const qc = ds.meta.qcSummary as Record<string, any>;
  return (
    <Analysis grounds={[g]} modeKey="replay" cfg={cfg} resetKey={t} badge={{ kind: 'HISTORICAL', text: new Date(t).toISOString().slice(0, 10) }}
      banner={<>
        <Note tone="info"><b>HISTORICAL REPLAY — not live.</b> Real {ds.meta.periodFromUtc.slice(0, 10)} → {ds.meta.periodToUtc.slice(0, 10)} hourly records from {ds.sites.length} CPCB/TNPCB reference monitors, replayed with their real timestamps, gaps and outages. Nothing shown here is happening now.</Note>
        <Note tone="warn">Two physical sites are <b>not</b> enough for the three-site leave-one-station-out validation, so no validation is claimed for Vellore. The ground location is a placeholder ({ds.meta.ground.lat}, {ds.meta.ground.lon}), not a verified cricket-ground coordinate.</Note>
      </>}
      aboveTitle="Time travel through 2025" above={<ReplayControls ds={ds} t={t} setT={setT} timeline={timeline} cfg={cfg} />}
      belowTitle="Dataset, quality control and duplicate handling" below={
        <Section title="Counts reconcile: input = excluded + retained">
          <table className="w-full text-left text-xs"><thead className="muted"><tr><th className="py-1">Site</th><th>Input</th><th>Retained</th><th>Excluded</th><th>Flagged kept</th><th>Reporting cadence</th></tr></thead>
            <tbody>{ds.sites.map((s) => { const c = qc[s.key] ?? {}; return <tr key={s.key} className="border-t border-white/5"><td className="py-1">{s.name}{s.mergedFrom.length ? <span className="muted"> (+{s.mergedFrom.length} duplicate record merged)</span> : ''}</td><td>{c.input}</td><td>{c.retained}</td><td>{c.excluded} {c.excludedBy ? `(${Object.entries(c.excludedBy).map(([k, v]) => `${k.replace('_', ' ')} ${v}`).join(', ')})` : ''}</td><td>{c.flaggedRetained}</td><td>{s.cadenceMin != null ? `~${s.cadenceMin} min (observed)` : 'unknown'}</td></tr>; })}</tbody></table>
          <ul className="muted mt-3 list-disc space-y-1 pl-5 text-xs">{ds.meta.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </Section>} />
  );
}

// ---------------------------------------------------------------- 1 & 3b. live evidence
function useNow(everyMs = 60_000) {
  const [n, setN] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setN(Date.now()), everyMs); return () => clearInterval(id); }, [everyMs]);
  return n;
}

function LiveMode({ groundId, cfg, vellore, demoGate }: { groundId: string; cfg: Config; vellore?: boolean; demoGate?: boolean }) {
  const [snap, setSnap] = useState<LiveSnapshot | null | undefined>(undefined);
  useEffect(() => { loadLiveSnapshot().then((r) => setSnap(r.data)); }, []);
  const now = useNow();
  const [val, setVal] = useState<any | null>(null);
  useEffect(() => { if (demoGate) loadChennaiValidation().then((r) => setVal(r.data)); }, [demoGate]);
  // with VITE_API_URL set (production build on Amplify, or `npm run demo`) the live view reads the API first; the bundled snapshot is the visible fallback
  const [source, setSource] = useState<'snapshot' | 'api'>(API_URL ? 'api' : 'snapshot');
  const [api, setApi] = useState<{ snap: LiveGroundSnapshot; nowMs: number; runtime: ApiRuntime } | { error: string } | null>(null);
  const snapG = snap?.grounds.find((g) => g.ground.id === groundId);
  useEffect(() => {
    if (source !== 'api' || !snapG) return;
    loadApiGround(snapG.ground).then((r) => setApi('error' in r ? r : { snap: r.snap, nowMs: r.serverTimeMs, runtime: r.runtime }));
  }, [source, snapG]);

  if (snap === undefined) return <p className="muted mt-10 text-center">Loading…</p>;
  if (!snap || !snapG) return <Missing what="The live snapshot" cmd="npm run data:live" />;

  const useApi = source === 'api' && !!api && !('error' in api);
  const apiOk = useApi ? (api as { snap: LiveGroundSnapshot; runtime: ApiRuntime }) : null;
  // API stations are local by construction (the ingest radius is 25 km). Regional/distant CONTEXT still comes from the bundled snapshot, and is labelled as such.
  const g: LiveGroundSnapshot = apiOk ? { ...apiOk.snap, stations: [...apiOk.snap.stations, ...snapG.stations.filter((s) => s.tier !== 'local')] } : snapG;
  const runtimeLabel = (r: ApiRuntime | undefined) => (r === 'aws-lambda' ? 'AWS Lambda + DynamoDB' : r === 'local-emulation' ? 'Local API (emulation, not AWS)' : 'Server API');
  const apiState = api && 'error' in api ? 'down' : api ? 'ok' : source === 'api' ? 'loading' : 'off';
  const status = liveStatus(g, now);
  const gd: GroundData = { ground: { id: g.ground.id, name: g.ground.name, lat: g.ground.lat, lon: g.ground.lon }, observations: localEvidence(g), nowMs: now };
  const badge = status.state === 'live' ? { kind: 'LIVE' as const, text: `freshest ${fmtAge((status.freshestAgeHours ?? 0) * 60)} old` }
    : status.state === 'stale' ? { kind: 'STALE' as const, text: 'no fresh local data' } : { kind: 'NO DATA' as const, text: 'no local readings' };
  const retrievedMs = Date.parse(snap.retrievedAtUtc);

  const sourceToggle = API_URL ? (
    <div className="panel2 mt-6 inline-flex items-center gap-1 p-1 text-xs" role="group" aria-label="Evidence source">
      {(['snapshot', 'api'] as const).map((s) => <button key={s} aria-pressed={source === s} onClick={() => setSource(s)} className="rounded-lg px-3 py-1.5 font-medium" style={source === s ? { background: 'var(--accent)', color: '#061226' } : undefined}>{s === 'snapshot' ? 'Bundled snapshot' : runtimeLabel(apiOk?.runtime)}</button>)}
      {api && 'error' in api && <span className="px-2" style={{ color: 'var(--abstain)' }}>API unreachable ({api.error}) — showing the bundled snapshot instead</span>}
      {apiState === 'loading' && <span className="muted px-2">contacting API…</span>}
    </div>
  ) : null;

  const locked = demoGate && status.state !== 'live';
  const banner = (
    <>
      {sourceToggle}
      <Note tone={status.state === 'live' ? 'info' : 'warn'}>
        <b>{status.state === 'live' ? 'LIVE — confirmed by observation timestamps.' : 'NOT LIVE.'}</b> {status.reason} {apiOk ? <>Evidence read from <b>{runtimeLabel(apiOk.runtime)}</b>; each reading keeps the time it was <i>measured</i>, not when it was ingested. Regional and distant context below is from the bundled snapshot retrieved {snap.retrievedAtUtc.slice(0, 16).replace('T', ' ')} UTC.</> : <>Snapshot retrieved {snap.retrievedAtUtc.slice(0, 16).replace('T', ' ')} UTC ({fmtAge((now - retrievedMs) / 60000)} ago) — retrieval time is never used as measurement time.</>}
      </Note>
      {demoGate && (() => { const c = val?.results?.find((r: any) => r.policy === val.primaryPolicy)?.validation?.calibratedParamsOnTest; return c ? <Note tone="warn">On the real Chennai validation (see the other tab) this estimator ran <b>{Math.abs(c.metrics.bias).toFixed(1)} µg/m³ {c.metrics.bias < 0 ? 'low' : 'high'}</b> on average and its nominal 95% interval covered the held-out reading <b>{Math.round(100 * c.metrics.coverage)}%</b> of the time. Treat a GO close to the line with extra caution.</Note> : null; })()}
      {vellore && <Note tone="warn">The Vellore ground coordinates ({g.ground.lat}, {g.ground.lon}) are a <b>placeholder</b>, not a verified cricket-ground location; edit <code>infra/grounds.json</code>. Only stations within 25 km count as local evidence. Regional stations are shown below for context and are never used as Vellore readings.</Note>}
    </>
  );
  const context = (
    <Chapter no="G" title="Stations around this ground" hint="Where every station is and what it last reported — with the measurement time, never the retrieval time. Only local stations can ever be evidence; regional and distant ones are context.">
      <RegionalContext g={g} nowMs={now} maxAgeMin={cfg.maxAgeMin} />
    </Chapter>
  );

  if (locked) return (
    <>
      {banner}
      <div className="panel mt-5 p-6"><ModeBadge kind="STALE" /><h2 className="mt-3 text-lg font-bold">Live demo unavailable right now</h2><p className="muted mt-1 text-sm">A live demonstration is only enabled when a fresh API check confirms a local observation newer than 3 hours. {status.reason}</p><p className="muted mt-1 text-xs">Refresh with <code>npm run data:live</code>.</p></div>
      {context}
    </>
  );
  return <Analysis grounds={[gd]} modeKey={`live-${groundId}`} cfg={cfg} badge={badge} banner={banner} resetKey={useApi ? 'api' : 'snap'} footer={context} />;
}

// ---------------------------------------------------------------- 3. chennai
function ChennaiMode({ cfg }: { cfg: Config }) {
  const [tab, setTab] = useState<'validation' | 'live'>(() => (new URLSearchParams(location.search).get('tab') === 'live' ? 'live' : 'validation'));
  const [val, setVal] = useState<any | null | undefined>(undefined);
  useEffect(() => { loadChennaiValidation().then((r) => setVal(r.data)); }, []);
  return (
    <>
      <Note tone="info"><b>This tab is Chennai, not Vellore.</b> Chennai has a dense CPCB/TNPCB monitoring network, so it is used to validate the method on real data and to demonstrate live multi-station operation. Chennai readings are never used for Vellore.</Note>
      <div className="mt-8"><Tabs label="Chennai views" value={tab} onChange={setTab} tabs={[{ id: 'validation', label: 'External validation' }, { id: 'live', label: 'Live demo' }]} /></div>
      {tab === 'validation' && (val === undefined ? <p className="muted mt-10 text-center">Loading…</p> : val ? <div className="mt-5"><ChennaiValidation data={val} /></div> : <Missing what="The Chennai validation" cmd="npm run data:chennai" />)}
      {tab === 'live' && <LiveMode key="c" groundId="CHN" cfg={cfg} demoGate />}
    </>
  );
}
