import { useEffect, useMemo, useRef, useState } from 'react';
import type { Config, ReplayDataset, TimelineEntry, Verdict } from '@fieldwise/engine';
import { VERDICT_STYLE, VerdictChip } from './ui';
import { istOf } from './Regional';
import { fmtAge } from '../lib/explain';

const H = 3_600_000;
const COL: Record<Verdict, string> = { GO: 'var(--go)', 'NO-GO': 'var(--nogo)', ABSTAIN: 'var(--abstain)' };
const GAP_MS = 3 * H; // a site counts as "reporting" while its readings are at most 3 h apart

/** Merge consecutive points (≤ gapMs apart) into [start,end] segments, so real reporting gaps stay visible as gaps. */
function segments(times: number[], gapMs: number): [number, number][] {
  const out: [number, number][] = [];
  for (const t of times) { const last = out[out.length - 1]; if (last && t - last[1] <= gapMs) last[1] = t; else out.push([t, t]); }
  return out;
}
/** index of the last element ≤ t, or -1 */
function lastAtOrBefore(a: number[], t: number) { let lo = 0, hi = a.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m] <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
const fmtUtc = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

/** Time travel over the real historical record: large, scrubbable, with decision bands, reporting gaps and QC-removed records kept distinct. */
export default function ReplayControls({ ds, t, setT, timeline, cfg }: { ds: ReplayDataset; t: number; setT: (t: number) => void; timeline: TimelineEntry[]; cfg: Config }) {
  const t0 = timeline[0]?.t ?? t, t1 = timeline[timeline.length - 1]?.t ?? t;
  const [playing, setPlaying] = useState(false);
  const [stepH, setStepH] = useState(1);
  const [hover, setHover] = useState<{ ms: number; x: number } | null>(null);
  const tRef = useRef(t); tRef.current = t;
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(900);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(320, Math.round(el.clientWidth))));
    ro.observe(el); setW(Math.max(320, Math.round(el.clientWidth)));
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => { const n = tRef.current + stepH * H; if (n > t1) { setPlaying(false); return; } setT(n); }, 220);
    return () => clearInterval(id);
  }, [playing, stepH, t1, setT]);

  const BAND_Y = 22, BAND_H = 44, ROW_H = 24, ROW_GAP = 58;
  const x = (ms: number) => ((ms - t0) / Math.max(1, t1 - t0)) * W;
  const msAt = (px: number) => t0 + Math.max(0, Math.min(1, px / W)) * (t1 - t0);
  const verdictSegs = useMemo(() => {
    const out: { from: number; to: number; v: Verdict }[] = [];
    for (const e of timeline) { const l = out[out.length - 1]; if (l && l.v === e.verdict) l.to = e.t + H; else out.push({ from: e.t, to: e.t + H, v: e.verdict }); }
    return out;
  }, [timeline]);
  const sites = useMemo(() => ds.sites.map((s) => {
    const times = (ds.series[s.key] ?? []).map((p) => p[0]).sort((a, b) => a - b);
    const ex = (ds.excluded[s.key] ?? []).map((e) => e[0]).sort((a, b) => a - b);
    return { s, times, seg: segments(times, GAP_MS), ex };
  }), [ds]);
  const rowY = (i: number) => BAND_Y + BAND_H + 34 + i * ROW_GAP;
  const axisY = rowY(sites.length) - 8;
  const svgH = axisY + 30;
  const months = useMemo(() => {
    const out: { ms: number; label: string }[] = []; const d = new Date(t0); d.setUTCDate(1); d.setUTCHours(0, 0, 0, 0); d.setUTCMonth(d.getUTCMonth() + 1);
    while (d.getTime() < t1) { out.push({ ms: d.getTime(), label: d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' }) + (d.getUTCMonth() === 0 ? ` ${d.getUTCFullYear()}` : '') }); d.setUTCMonth(d.getUTCMonth() + 1); }
    return out;
  }, [t0, t1]);

  const verdictAt = (ms: number): TimelineEntry | undefined => timeline[Math.max(0, Math.min(timeline.length - 1, Math.round((ms - t0) / H)))];
  const cur = verdictAt(t);
  const idx = Math.max(0, timeline.findIndex((e) => e.t >= t));
  const nextChange = () => { for (let i = idx + 1; i < timeline.length; i++) if (timeline[i].verdict !== timeline[idx].verdict) { setT(timeline[i].t); return; } };
  const prevChange = () => { for (let i = idx - 1; i >= 0; i--) if (timeline[i].verdict !== timeline[idx].verdict) { setT(timeline[i].t); return; } };
  const clamp = (v: number) => Math.max(t0, Math.min(t1, v));
  const counts = useMemo(() => { const c = { GO: 0, 'NO-GO': 0, ABSTAIN: 0 }; for (const e of timeline) c[e.verdict]++; return c; }, [timeline]);
  const total = Math.max(1, timeline.length);

  const rel = (e: React.PointerEvent) => e.clientX - e.currentTarget.getBoundingClientRect().left;
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => { const px = rel(e); setHover({ ms: msAt(px), x: px }); if (e.buttons === 1) setT(clamp(Math.round(msAt(px) / H) * H)); };
  const onDown = (e: React.PointerEvent<SVGSVGElement>) => { e.currentTarget.setPointerCapture(e.pointerId); setPlaying(false); setT(clamp(Math.round(msAt(rel(e)) / H) * H)); };

  const hv = hover ? verdictAt(hover.ms) : undefined;
  const tip = hover && hv ? (
    <div className="tl-tip" style={{ left: Math.min(Math.max(0, hover.x + 14), W - 210), top: BAND_Y + BAND_H + 8 }}>
      <div className="tnum font-semibold">{fmtUtc(hover.ms)}</div>
      <div className="muted mb-1">{istOf(new Date(hover.ms).toISOString())}</div>
      <div className="mb-1">Decision: <b style={{ color: COL[hv.verdict] }}>{hv.verdict}</b> <span className="muted">· {hv.nUsed} site(s) used</span></div>
      {sites.map((r) => {
        const i = lastAtOrBefore(r.times, hover.ms), age = i >= 0 ? hover.ms - r.times[i] : null;
        const rm = r.ex.filter((e) => e >= hover.ms - H / 2 && e < hover.ms + H / 2).length;
        const ok = age != null && age <= GAP_MS;
        return <div key={r.s.key} className="mt-0.5"><span style={{ color: ok ? 'var(--hist)' : 'var(--faint)' }}>{ok ? '●' : '○'}</span> {r.s.name.split(',')[0]} <span className="muted">— {ok ? `reporting (last ${fmtAge(age! / 60000)} ago)` : age == null ? 'no data yet' : `gap: nothing for ${fmtAge(age / 60000)}`}{rm ? ` · ${rm} removed by QC` : ''}</span></div>;
      })}
    </div>
  ) : null;

  return (
    <div className="panel p-5 sm:p-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">Now showing</div>
          <div className="serif tnum mt-1 text-3xl sm:text-4xl">{new Date(t).toISOString().slice(0, 10)} <span className="muted text-xl">{new Date(t).toISOString().slice(11, 16)} UTC</span></div>
          <div className="muted text-sm">{istOf(new Date(t).toISOString())}</div>
        </div>
        <div className="flex items-center gap-3">{cur && <VerdictChip v={cur.verdict} />}<span className="muted text-xs">{ds.sites.length} real sites · threshold {cfg.threshold} µg/m³</span></div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button className="tl-btn tl-play" onClick={() => setPlaying((p) => !p)} aria-pressed={playing}>{playing ? '❚❚  Pause' : '▶  Play'}</button>
        <button className="tl-btn" onClick={prevChange} title="Jump to the previous time the decision changed">↶ Previous change</button>
        <button className="tl-btn" onClick={nextChange} title="Jump to the next time the decision changes">Next change ↷</button>
        <span className="mx-1 hidden h-6 w-px sm:block" style={{ background: 'var(--line)' }} />
        <button className="tl-btn" onClick={() => setT(clamp(t - 24 * H))} aria-label="Back one day">−1 d</button>
        <button className="tl-btn" onClick={() => setT(clamp(t - H))} aria-label="Back one hour">−1 h</button>
        <button className="tl-btn" onClick={() => setT(clamp(t + H))} aria-label="Forward one hour">+1 h</button>
        <button className="tl-btn" onClick={() => setT(clamp(t + 24 * H))} aria-label="Forward one day">+1 d</button>
        <label className="muted ml-auto flex items-center gap-2 text-xs">Speed
          <select value={stepH} onChange={(e) => setStepH(Number(e.target.value))} className="px-2 py-1" aria-label="Playback speed in hours per step">
            <option value={1}>1 h per tick</option><option value={6}>6 h per tick</option><option value={24}>1 day per tick</option>
          </select>
        </label>
      </div>

      <div ref={box} className="relative mt-6 select-none">
        <svg width={W} height={svgH} className="block touch-none" onPointerMove={onMove} onPointerDown={onDown} onPointerLeave={() => setHover(null)} role="img" aria-label="Timeline: decision over time and each site's reporting record">
          <defs>
            <pattern id="hatch-abs" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="rgba(240,178,74,.20)" /><rect width="2.4" height="7" fill="rgba(240,178,74,.7)" /></pattern>
            <pattern id="hatch-gap" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="rgba(150,185,230,.05)" /><circle cx="3" cy="3" r=".9" fill="rgba(150,185,230,.28)" /></pattern>
          </defs>
          {months.map((m) => <line key={m.ms} x1={x(m.ms)} x2={x(m.ms)} y1={BAND_Y - 4} y2={axisY} stroke="rgba(150,185,230,.1)" />)}

          <text x={14} y={14} fontSize={12} fill="var(--muted)">Decision at each hour</text>
          {verdictSegs.map((s, i) => <rect key={i} x={x(s.from)} y={BAND_Y} width={Math.max(0.8, x(s.to) - x(s.from))} height={BAND_H} fill={s.v === 'ABSTAIN' ? 'url(#hatch-abs)' : COL[s.v]} opacity={s.v === 'ABSTAIN' ? 1 : 0.82} rx={1} />)}

          {sites.map((r, i) => {
            const y = rowY(i);
            return (
              <g key={r.s.key}>
                <text x={0} y={y - 8} fontSize={12} fill="var(--text)">{r.s.name.split(',')[0]}<tspan fill="var(--muted)" dx={8}>{r.seg.length > 1 ? `${r.seg.length} reporting periods` : 'reporting'}{r.ex.length ? ` · ${r.ex.length} records removed by QC` : ''}</tspan></text>
                <rect x={0} y={y} width={W} height={ROW_H} fill="url(#hatch-gap)" rx={2} />
                {r.seg.map((g, k) => <rect key={k} x={x(g[0])} y={y} width={Math.max(1.2, x(g[1]) - x(g[0]))} height={ROW_H} fill="var(--hist)" opacity={0.78} rx={1} />)}
                {r.ex.map((e, k) => <path key={`e${k}`} d={`M${x(e)} ${y + ROW_H + 2} l3 4.5 l-3 4.5 l-3 -4.5z`} fill="var(--sim)" />)}
              </g>
            );
          })}

          {months.map((m) => <text key={`l${m.ms}`} x={x(m.ms) + 4} y={axisY + 18} fontSize={12} fill="var(--muted)">{m.label}</text>)}
          {hover && <line x1={hover.x} x2={hover.x} y1={BAND_Y - 4} y2={axisY} stroke="rgba(238,244,251,.35)" strokeDasharray="3 3" />}
          <line x1={x(t)} x2={x(t)} y1={BAND_Y - 8} y2={axisY} stroke="var(--text)" strokeWidth={2} />
          <circle cx={x(t)} cy={BAND_Y - 8} r={5.5} fill="var(--text)" />
        </svg>
        {tip}
      </div>

      <input type="range" className="mt-2" min={t0} max={t1} step={H} value={t} onChange={(e) => setT(Number(e.target.value))} aria-label="Replay time (arrow keys step one hour)" />

      <div className="mt-5 grid gap-x-8 gap-y-3 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
        {(['GO', 'NO-GO', 'ABSTAIN'] as Verdict[]).map((v) => (
          <div key={v} className="flex items-center gap-3">
            <svg width="28" height="14" aria-hidden><rect width="28" height="14" rx="2" fill={v === 'ABSTAIN' ? 'url(#hatch-abs)' : COL[v]} opacity={v === 'ABSTAIN' ? 1 : 0.82} /></svg>
            <span><b style={{ color: COL[v] }}>{VERDICT_STYLE[v].label}</b> <span className="muted">{counts[v].toLocaleString()} h · {Math.round((100 * counts[v]) / total)} %</span></span>
          </div>
        ))}
        <div className="flex items-center gap-3"><svg width="28" height="14" aria-hidden><rect width="28" height="14" rx="2" fill="var(--hist)" opacity=".78" /></svg><span className="muted">Site reporting</span></div>
        <div className="flex items-center gap-3"><svg width="28" height="14" aria-hidden><rect width="28" height="14" rx="2" fill="url(#hatch-gap)" stroke="rgba(150,185,230,.25)" /></svg><span className="muted">Reporting gap — a real outage, never filled in</span></div>
        <div className="flex items-center gap-3"><svg width="28" height="14" aria-hidden><path d="M14 1 l5 6 l-5 6 l-5 -6z" fill="var(--sim)" /></svg><span className="muted">Record removed by quality control</span></div>
      </div>
      <p className="muted mt-3 text-xs">Hover for the exact hour, drag to scrub. A site counts as reporting while its readings are at most 3 h apart. Decision bands use the threshold set at the top of the page.</p>
    </div>
  );
}
