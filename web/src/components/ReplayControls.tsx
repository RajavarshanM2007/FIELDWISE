import { useEffect, useMemo, useRef, useState } from 'react';
import type { Config, ReplayDataset, TimelineEntry, Verdict } from '@fieldwise/engine';
import { VERDICT_STYLE, VerdictChip } from './ui';
import { istOf } from './Regional';

const H = 3_600_000;
const COL: Record<Verdict, string> = { GO: 'var(--go)', 'NO-GO': 'var(--nogo)', ABSTAIN: 'var(--abstain)' };

/** Merge consecutive points (≤ `gapMs` apart) into [start,end] segments, so real reporting gaps are visible as gaps. */
function segments(times: number[], gapMs: number): [number, number][] {
  const out: [number, number][] = [];
  for (const t of times) { const last = out[out.length - 1]; if (last && t - last[1] <= gapMs) last[1] = t; else out.push([t, t]); }
  return out;
}

/** Time travel over the real historical record: scrub, step, play, and jump to the next time the decision changes. */
export default function ReplayControls({ ds, t, setT, timeline, cfg }: { ds: ReplayDataset; t: number; setT: (t: number) => void; timeline: TimelineEntry[]; cfg: Config }) {
  const t0 = timeline[0]?.t ?? t, t1 = timeline[timeline.length - 1]?.t ?? t;
  const [playing, setPlaying] = useState(false);
  const [stepH, setStepH] = useState(1);
  const tRef = useRef(t); tRef.current = t;
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => { const n = tRef.current + stepH * H; if (n > t1) { setPlaying(false); return; } setT(n); }, 250);
    return () => clearInterval(id);
  }, [playing, stepH, t1, setT]);

  const W = 900, padL = 118, padR = 8, rowH = 16;
  const x = (ms: number) => padL + ((ms - t0) / Math.max(1, t1 - t0)) * (W - padL - padR);
  const verdictSegs = useMemo(() => {
    const out: { from: number; to: number; v: Verdict }[] = [];
    for (const e of timeline) { const l = out[out.length - 1]; if (l && l.v === e.verdict) l.to = e.t + H; else out.push({ from: e.t, to: e.t + H, v: e.verdict }); }
    return out;
  }, [timeline]);
  const siteRows = useMemo(() => ds.sites.map((s) => ({ s, seg: segments((ds.series[s.key] ?? []).map((p) => p[0]), 3 * H), ex: (ds.excluded[s.key] ?? []).map((e) => e[0]) })), [ds]);
  const H_SVG = 26 + siteRows.length * (rowH + 6) + 22;

  const cur = timeline.find((e) => e.t >= t) ?? timeline[timeline.length - 1];
  const idx = timeline.findIndex((e) => e.t >= t);
  const nextChange = () => { for (let i = Math.max(0, idx) + 1; i < timeline.length; i++) if (timeline[i].verdict !== timeline[Math.max(0, idx)].verdict) { setT(timeline[i].t); return; } };
  const prevChange = () => { for (let i = Math.max(0, idx) - 1; i >= 0; i--) if (timeline[i].verdict !== timeline[Math.max(0, idx)].verdict) { setT(timeline[i].t); return; } };
  const clamp = (v: number) => Math.max(t0, Math.min(t1, v));
  const counts = useMemo(() => { const c = { GO: 0, 'NO-GO': 0, ABSTAIN: 0 }; for (const e of timeline) c[e.verdict]++; return c; }, [timeline]);

  const onSvg = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    if (e.buttons === 1 || e.type === 'pointerdown') setT(clamp(t0 + ((px - padL) / (W - padL - padR)) * (t1 - t0)));
  };

  return (
    <section className="panel p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold tracking-tight">Time travel</h2>
          <p className="muted text-xs">Real hourly records from {ds.sites.length} sites. At each moment the engine sees only what had been reported by then.</p>
        </div>
        <div className="text-right">
          <div className="text-sm font-semibold tabular-nums">{new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC</div>
          <div className="muted text-xs">{istOf(new Date(t).toISOString())}</div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <button className="chip hover:bg-white/5" onClick={() => setT(clamp(t - 24 * H))} aria-label="Back one day">⏮ −1 d</button>
        <button className="chip hover:bg-white/5" onClick={() => setT(clamp(t - H))} aria-label="Back one hour">◀ −1 h</button>
        <button className="chip hover:bg-white/5" style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }} onClick={() => setPlaying((p) => !p)} aria-pressed={playing}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
        <button className="chip hover:bg-white/5" onClick={() => setT(clamp(t + H))} aria-label="Forward one hour">+1 h ▶</button>
        <button className="chip hover:bg-white/5" onClick={() => setT(clamp(t + 24 * H))} aria-label="Forward one day">+1 d ⏭</button>
        <button className="chip hover:bg-white/5" onClick={prevChange}>↶ previous change</button>
        <button className="chip hover:bg-white/5" onClick={nextChange}>next change ↷</button>
        <label className="muted ml-auto flex items-center gap-1">speed
          <select value={stepH} onChange={(e) => setStepH(Number(e.target.value))} className="rounded bg-black/30 px-1 py-0.5" aria-label="Playback speed in hours per step">
            <option value={1}>1 h/step</option><option value={6}>6 h/step</option><option value={24}>1 d/step</option>
          </select>
        </label>
        {cur && <VerdictChip v={cur.verdict} small />}
      </div>

      <input type="range" className="mt-3" min={t0} max={t1} step={H} value={t} onChange={(e) => setT(Number(e.target.value))} aria-label="Replay time" />

      <svg viewBox={`0 0 ${W} ${H_SVG}`} className="mt-2 w-full touch-none select-none" onPointerDown={onSvg} onPointerMove={onSvg} role="img" aria-label="Timeline of data availability and decisions">
        <text x={0} y={17} fontSize={10} fill="var(--muted)">decision</text>
        {verdictSegs.map((s, i) => <rect key={i} x={x(s.from)} y={6} width={Math.max(0.6, x(s.to) - x(s.from))} height={16} fill={COL[s.v]} opacity={0.85} />)}
        {siteRows.map((r, i) => {
          const y = 28 + i * (rowH + 6);
          return (
            <g key={r.s.key}>
              <text x={0} y={y + 11} fontSize={10} fill="var(--muted)">{r.s.name.split(',')[0].slice(0, 18)}</text>
              <rect x={padL} y={y} width={W - padL - padR} height={rowH} fill="var(--panel2)" />
              {r.seg.map((g, k) => <rect key={k} x={x(g[0])} y={y} width={Math.max(0.8, x(g[1]) - x(g[0]))} height={rowH} fill="#38bdf8" opacity={0.8} />)}
              {r.ex.map((e, k) => <rect key={`e${k}`} x={x(e)} y={y} width={0.9} height={rowH} fill="#f87171" />)}
            </g>
          );
        })}
        <line x1={x(t)} x2={x(t)} y1={0} y2={H_SVG - 14} stroke="var(--text)" strokeWidth={1.5} />
        {[0, 0.25, 0.5, 0.75, 1].map((f) => { const ms = t0 + f * (t1 - t0); return <text key={f} x={x(ms)} y={H_SVG - 2} fontSize={9} fill="var(--muted)" textAnchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}>{new Date(ms).toISOString().slice(0, 10)}</text>; })}
      </svg>
      <div className="muted mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
        <span><span style={{ color: '#38bdf8' }}>▮</span> reporting (gaps = real outages, not filled in)</span>
        <span><span style={{ color: '#f87171' }}>▮</span> removed by quality control</span>
        <span>decision over time: <span style={{ color: COL.GO }}>GO {counts.GO}</span> · <span style={{ color: COL['NO-GO'] }}>NO-GO {counts['NO-GO']}</span> · <span style={{ color: COL.ABSTAIN }}>ABSTAIN {counts.ABSTAIN}</span> hours (threshold {cfg.threshold})</span>
      </div>
      <span hidden>{VERDICT_STYLE.GO.label}</span>
    </section>
  );
}
