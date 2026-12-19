import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { evidenceAt, liveStatus, localEvidence, verdictTimeline, withConfig } from '@fieldwise/engine';
import type { Config, LiveGroundSnapshot, LiveSnapshot, ReplayDataset } from '@fieldwise/engine';
import { API_URL, loadApiGround, loadChennaiValidation, loadLiveSnapshot, loadReplay, simulatedGrounds } from './lib/data';
import type { GroundData } from './lib/data';
import { fmtAge } from './lib/explain';
import { ModeBadge, Section } from './components/ui';
import Analysis from './components/Analysis';
import ChennaiValidation from './components/ChennaiValidation';
import { RegionalPanel, StationTable } from './components/Regional';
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
  const cfg = useMemo(() => withConfig({ threshold }), [threshold]);
  const pick = (m: ModeId) => { setMode(m); const u = new URL(location.href); u.searchParams.set('mode', m); history.replaceState(null, '', u); };

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16 pt-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="logo grid h-11 w-11 place-items-center rounded-xl text-xl font-black text-white" aria-hidden>F</div>
          <div><h1 className="text-xl font-extrabold leading-tight tracking-tight"><span className="brand">FIELDWISE</span> <span className="muted font-medium">· Clear Air Window</span></h1>
            <p className="muted text-xs">Don't just trust the air-quality number. Trust the evidence behind it.</p></div>
        </div>
        <label className="panel2 flex items-center gap-2 px-3 py-1.5 text-xs">
          <span className="muted">PM2.5 line</span>
          <input type="number" min={5} max={300} value={threshold} onChange={(e) => setThreshold(Math.max(5, Math.min(300, Number(e.target.value) || 60)))} className="w-14 rounded bg-black/30 px-1 py-0.5 text-right" aria-label="PM2.5 threshold in micrograms per cubic metre" />
          <span className="muted">µg/m³</span>
        </label>
      </header>

      <section className="hero" aria-label="What FIELDWISE does">
        <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">Is the evidence good enough to <span className="brand">act on</span>?</h2>
        <p className="muted mt-2 max-w-2xl text-sm">Most air-quality apps show a number. FIELDWISE shows whether the number deserves your trust: it decides, abstains when evidence is weak, finds the smallest change that would flip the call, and tells you which measurement to take next.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <span className="pill" style={{ color: 'var(--go)' }}><i />GO</span><span className="pill" style={{ color: 'var(--nogo)' }}><i />NO-GO</span><span className="pill" style={{ color: 'var(--abstain)' }}><i />ABSTAIN</span>
          <span className="pill" style={{ color: '#38bdf8' }}>Flip analysis</span><span className="pill" style={{ color: '#c084fc' }}>Value of information</span><span className="pill" style={{ color: '#5eead4' }}>Every reading labelled live · historical · simulated</span>
        </div>
      </section>

      <nav className="mt-5 flex gap-2 overflow-x-auto pb-1" aria-label="Data mode" role="tablist">
        {MODES.map((m) => (
          <button key={m.id} role="tab" aria-selected={mode === m.id} onClick={() => pick(m.id)} title={m.label}
            className={`panel2 shrink-0 px-3 py-2 text-left text-xs font-medium ${mode === m.id ? 'tab-active' : ''}`} >
            <span className="block text-[13px]">{m.label.split(' — ')[0]}</span><span className="muted block">{m.label.split(' — ')[1] ?? ''}</span>
          </button>
        ))}
      </nav>

      {mode === 'vellore-live' && <LiveMode key="v" groundId="VLR" cfg={cfg} vellore />}
      {mode === 'vellore-replay' && <ReplayMode cfg={cfg} />}
      {mode === 'chennai' && <ChennaiMode cfg={cfg} />}
      {mode === 'simulated' && <SimulatedMode cfg={cfg} />}
      <p className="muted mt-10 text-center text-[11px]">FIELDWISE · built for WeMakeDevs × AWS Winter Hacks 2026 · compares estimated PM2.5 with a line you choose; not medical advice.</p>
    </div>
  );
}

function Note({ children, tone = 'muted' }: { children: React.ReactNode; tone?: 'muted' | 'warn' | 'sim' | 'info' }) {
  const c = { muted: 'var(--line)', warn: 'var(--abstain)', sim: 'var(--sim)', info: '#38bdf8' }[tone];
  return <div className="mt-4 rounded-xl border px-4 py-2 text-xs" style={{ borderColor: c, color: tone === 'muted' ? 'var(--muted)' : c }} role="note">{children}</div>;
}
const Missing = ({ what, cmd }: { what: string; cmd: string }) => (
  <div className="panel mt-6 p-6 text-sm"><b>{what} has not been built yet.</b><p className="muted mt-1">Nothing is shown rather than anything invented. Build it from real OpenAQ data with <code>{cmd}</code> (needs <code>OPENAQ_API_KEY</code>), then reload.</p></div>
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
      above={<div className="mt-5"><ReplayControls ds={ds} t={t} setT={setT} timeline={timeline} cfg={cfg} /></div>}
      below={
        <Section title="Dataset, quality control and duplicate handling" hint="Counts reconcile: input = excluded + retained.">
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
  const [source, setSource] = useState<'snapshot' | 'api'>('snapshot');
  const [api, setApi] = useState<{ snap: LiveGroundSnapshot; nowMs: number } | { error: string } | null>(null);
  const snapG = snap?.grounds.find((g) => g.ground.id === groundId);
  useEffect(() => {
    if (source !== 'api' || !snapG) return;
    loadApiGround(snapG.ground).then((r) => setApi('error' in r ? r : { snap: r.snap, nowMs: r.serverTimeMs }));
  }, [source, snapG]);

  if (snap === undefined) return <p className="muted mt-10 text-center">Loading…</p>;
  if (!snap || !snapG) return <Missing what="The live snapshot" cmd="npm run data:live" />;

  const useApi = source === 'api' && api && !('error' in api);
  const g: LiveGroundSnapshot = useApi ? (api as { snap: LiveGroundSnapshot }).snap : snapG;
  const status = liveStatus(g, now);
  const gd: GroundData = { ground: { id: g.ground.id, name: g.ground.name, lat: g.ground.lat, lon: g.ground.lon }, observations: localEvidence(g), nowMs: now };
  const badge = status.state === 'live' ? { kind: 'LIVE' as const, text: `freshest ${fmtAge((status.freshestAgeHours ?? 0) * 60)} old` }
    : status.state === 'stale' ? { kind: 'STALE' as const, text: 'no fresh local data' } : { kind: 'NO DATA' as const, text: 'no local readings' };
  const retrievedMs = Date.parse(snap.retrievedAtUtc);
  const local = g.stations.filter((s) => s.tier === 'local');

  const sourceToggle = API_URL ? (
    <div className="panel2 mt-4 flex items-center gap-1 p-1 text-xs" role="group" aria-label="Evidence source">
      {(['snapshot', 'api'] as const).map((s) => <button key={s} aria-pressed={source === s} onClick={() => setSource(s)} className="rounded-lg px-3 py-1.5 font-medium" style={source === s ? { background: 'var(--accent)', color: '#042f2e' } : undefined}>{s === 'snapshot' ? 'Snapshot file' : 'AWS API (DynamoDB)'}</button>)}
      {api && 'error' in api && <span className="px-2 text-red-300">API: {api.error}</span>}
    </div>
  ) : null;

  const locked = demoGate && status.state !== 'live';
  const banner = (
    <>
      {sourceToggle}
      <Note tone={status.state === 'live' ? 'info' : 'warn'}>
        <b>{status.state === 'live' ? 'LIVE — confirmed by observation timestamps.' : 'NOT LIVE.'}</b> {status.reason} Snapshot retrieved {snap.retrievedAtUtc.slice(0, 16).replace('T', ' ')} UTC ({fmtAge((now - retrievedMs) / 60000)} ago) — retrieval time is never used as measurement time.
      </Note>
      {demoGate && (() => { const c = val?.results?.find((r: any) => r.policy === val.primaryPolicy)?.validation?.calibratedParamsOnTest; return c ? <Note tone="warn">On the real Chennai validation (see the other tab) this estimator ran <b>{Math.abs(c.metrics.bias).toFixed(1)} µg/m³ {c.metrics.bias < 0 ? 'low' : 'high'}</b> on average and its nominal 95% interval covered the held-out reading <b>{Math.round(100 * c.metrics.coverage)}%</b> of the time. Treat a GO close to the line with extra caution.</Note> : null; })()}
      {vellore && <Note tone="warn">The Vellore ground coordinates ({g.ground.lat}, {g.ground.lon}) are a <b>placeholder</b>, not a verified cricket-ground location; edit <code>infra/grounds.json</code>. Only stations within 25 km count as local evidence. Regional stations are shown below for context and are never used as Vellore readings.</Note>}
    </>
  );
  const stations = <Section title="Local stations (≤ 25 km)" hint="Measurement time, not retrieval time."><StationTable stations={local} nowMs={now} title="" /></Section>;
  const regional = <Section title="Regional context" hint="Not decision evidence."><RegionalPanel g={g} nowMs={now} /></Section>;

  if (locked) return (
    <>
      {banner}
      <div className="panel mt-5 p-6"><ModeBadge kind="STALE" /><h2 className="mt-3 text-lg font-bold">Live demo unavailable right now</h2><p className="muted mt-1 text-sm">A live demonstration is only enabled when a fresh API check confirms a local observation newer than 3 hours. {status.reason}</p><p className="muted mt-1 text-xs">Refresh with <code>npm run data:live</code>.</p></div>
      <div className="mt-5 space-y-5">{stations}{regional}</div>
    </>
  );
  return <Analysis grounds={[gd]} modeKey={`live-${groundId}`} cfg={cfg} badge={badge} banner={banner} resetKey={useApi ? 'api' : 'snap'} below={<>{stations}{regional}</>} />;
}

// ---------------------------------------------------------------- 3. chennai
function ChennaiMode({ cfg }: { cfg: Config }) {
  const [tab, setTab] = useState<'validation' | 'live'>(() => (new URLSearchParams(location.search).get('tab') === 'live' ? 'live' : 'validation'));
  const [val, setVal] = useState<any | null | undefined>(undefined);
  useEffect(() => { loadChennaiValidation().then((r) => setVal(r.data)); }, []);
  return (
    <>
      <Note tone="info"><b>This tab is Chennai, not Vellore.</b> Chennai has a dense CPCB/TNPCB monitoring network, so it is used to validate the method on real data and to demonstrate live multi-station operation. Chennai readings are never used for Vellore.</Note>
      <div className="mt-4 flex gap-2" role="tablist">
        {([['validation', 'External validation'], ['live', 'Live demo']] as const).map(([id, l]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className="panel2 px-3 py-1.5 text-xs font-medium" style={tab === id ? { borderColor: 'var(--accent)' } : undefined}>{l}</button>)}
      </div>
      {tab === 'validation' && (val === undefined ? <p className="muted mt-10 text-center">Loading…</p> : val ? <div className="mt-5"><ChennaiValidation data={val} /></div> : <Missing what="The Chennai validation" cmd="npm run data:chennai" />)}
      {tab === 'live' && <LiveMode key="c" groundId="CHN" cfg={cfg} demoGate />}
    </>
  );
}
