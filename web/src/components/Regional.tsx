import { useMemo, useState } from 'react';
import { DEFAULT_CONFIG, TIER_LIMITS, bearingDeg } from '@fieldwise/engine';
import type { LiveGroundSnapshot, LiveStation } from '@fieldwise/engine';
import { fmt, fmtAge as fmtAgeLong } from '../lib/explain';

export const istOf = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false, year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }) + ' IST';

type Tier = LiveStation['tier'];
const TIER: Record<Tier, { label: string; range: string; color: string; blurb: string }> = {
  local: { label: 'LOCAL', range: `within ${TIER_LIMITS.localKm} km`, color: 'var(--accent)', blurb: 'The only stations the engine may use as evidence. A local reading is eligible while it is fresh enough.' },
  regional: { label: 'REGIONAL', range: `${TIER_LIMITS.localKm}–${TIER_LIMITS.regionalKm} km`, color: '#9fb4d6', blurb: 'Context only. Air at this distance says little about this field, so these readings never enter the decision.' },
  distant: { label: 'DISTANT', range: `${TIER_LIMITS.regionalKm}–${TIER_LIMITS.distantKm} km`, color: '#7088ad', blurb: 'Context only. Shown so you can see the wider picture; never treated as a reading at the ground.' },
};

const ageMin = (s: LiveStation, nowMs: number) => (s.obsUtc ? Math.max(0, (nowMs - Date.parse(s.obsUtc)) / 60000) : null);
const classLabel = (c: string) => (c === 'reference' ? 'Reference-grade monitor' : c === 'low-cost' ? 'Low-cost sensor' : 'Instrument type unknown');

/** Plain-language status of one station. Local stations can be evidence; everything else is context. */
function statusOf(s: LiveStation, nowMs: number, maxAgeMin: number): { text: string; tone: 'ok' | 'warn' | 'ctx' | 'off' } {
  if (s.duplicateOf) return { text: `Duplicate record of ${s.duplicateOf} — one physical site, counted once`, tone: 'off' };
  if (s.tier !== 'local') return { text: 'Context only — not decision evidence', tone: 'ctx' };
  if (s.problem) return { text: s.problem, tone: 'warn' };
  if (s.isMobile) return { text: 'Mobile sensor — not eligible as fixed evidence', tone: 'warn' };
  const a = ageMin(s, nowMs);
  if (a == null || s.value == null) return { text: 'No reading', tone: 'warn' };
  if (a > maxAgeMin) return { text: `Too old to use as evidence (limit ${Math.round(maxAgeMin / 60)} h)`, tone: 'warn' };
  return { text: 'Eligible evidence', tone: 'ok' };
}
const TONE = { ok: 'var(--go)', warn: 'var(--abstain)', ctx: 'var(--muted)', off: 'var(--faint)' } as const;

interface Item { s: LiveStation; n: number | null }

/** Map positions: true bearing, but radius on a square-root scale so a 7 km and a 115 km station can share one picture. */
function GeoMap({ g, items, nowMs, hover, setHover }: { g: LiveGroundSnapshot; items: Item[]; nowMs: number; hover: string | null; setHover: (id: string | null) => void }) {
  const S = 520, c = S / 2, R = 218;
  const far = Math.max(0, ...items.map((i) => i.s.distKm));
  const dMax = far <= TIER_LIMITS.localKm ? TIER_LIMITS.localKm : far <= TIER_LIMITS.regionalKm ? TIER_LIMITS.regionalKm : TIER_LIMITS.distantKm;
  const rOf = (km: number) => R * Math.sqrt(Math.min(km, dMax) / dMax);
  const rings = [TIER_LIMITS.localKm, TIER_LIMITS.regionalKm, TIER_LIMITS.distantKm].filter((k) => k <= dMax);
  const pos = (s: LiveStation) => {
    const th = (bearingDeg(g.ground.lat, g.ground.lon, s.lat, s.lon) * Math.PI) / 180, r = rOf(s.distKm);
    return { x: c + r * Math.sin(th), y: c - r * Math.cos(th) };
  };
  const hv = items.find((i) => i.s.stationId === hover);
  return (
    <figure className="mx-auto w-full max-w-[540px]">
      <svg viewBox={`0 0 ${S} ${S}`} className="block w-full" role="img" aria-label={`Map of ${items.length} stations around ${g.ground.name}, by bearing and distance`}>
        <circle cx={c} cy={c} r={rOf(TIER_LIMITS.localKm)} fill="rgba(143,211,244,.07)" />
        {rings.map((k) => (
          <g key={k}>
            <circle cx={c} cy={c} r={rOf(k)} fill="none" stroke={k === TIER_LIMITS.localKm ? 'rgba(143,211,244,.6)' : 'rgba(150,185,230,.28)'} strokeDasharray={k === TIER_LIMITS.localKm ? undefined : '4 6'} />
            <text x={c} y={c - rOf(k) - 6} textAnchor="middle" fontSize={13} fill={k === TIER_LIMITS.localKm ? 'var(--accent)' : 'var(--muted)'}>{k === TIER_LIMITS.localKm ? `${k} km · local evidence zone` : `${k} km`}</text>
          </g>
        ))}
        <line x1={c} x2={c} y1={c - R - 22} y2={c + R + 4} stroke="rgba(150,185,230,.1)" /><line x1={c - R - 4} x2={c + R + 4} y1={c} y2={c} stroke="rgba(150,185,230,.1)" />
        <text x={c + 16} y={22} fontSize={13} fill="var(--muted)">N</text><path d={`M${c + 8} 26 l-4 -12 l8 0z`} fill="var(--muted)" />
        {items.filter((i) => i.n != null).map(({ s, n }) => {
          const p = pos(s), a = ageMin(s, nowMs), fresh = a != null && a <= 180, on = hover === s.stationId;
          const col = TIER[s.tier].color, r = s.tier === 'local' ? 13 : s.tier === 'regional' ? 11 : 9;
          return (
            <g key={s.stationId} onMouseEnter={() => setHover(s.stationId)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(s.stationId)} onBlur={() => setHover(null)} tabIndex={0} style={{ cursor: 'pointer', outline: 'none' }}>
              <title>{`${s.name} — ${s.value != null ? `${fmt(s.value)} µg/m³` : 'no reading'} · ${fmt(s.distKm, 1)} km · ${TIER[s.tier].label}`}</title>
              <circle cx={p.x} cy={p.y} r={on ? r + 4 : r} fill={s.tier === 'local' ? col : 'rgba(6,12,26,.9)'} fillOpacity={s.tier === 'local' ? (fresh ? 1 : 0.55) : 1} stroke={col} strokeWidth={s.tier === 'local' ? 1.5 : 1.8} strokeDasharray={fresh ? undefined : '3 3'} />
              <text x={p.x} y={p.y + 4.5} textAnchor="middle" fontSize={r > 10 ? 13 : 11} fontWeight={700} fill={s.tier === 'local' ? '#061226' : col}>{n}</text>
            </g>
          );
        })}
        <g>
          <path d={`M${c} ${c - 11} L${c + 11} ${c} L${c} ${c + 11} L${c - 11} ${c}Z`} fill="#eef4fb" /><circle cx={c} cy={c} r={3} fill="#061226" />
          <text x={c} y={c + 28} textAnchor="middle" fontSize={13} fill="#eef4fb">Ground</text>
        </g>
        {hv && hv.n != null && (() => { const p = pos(hv.s); const right = p.x < c + 40; return (
          <text x={right ? p.x + 20 : p.x - 20} y={p.y - 14} textAnchor={right ? 'start' : 'end'} fontSize={14} fill="#eef4fb" stroke="#060c1a" strokeWidth={4} paintOrder="stroke">{hv.s.name.split(',')[0]} · {hv.s.value != null ? `${fmt(hv.s.value)} µg/m³` : '—'}</text>
        ); })()}
      </svg>
      <figcaption className="muted mt-3 space-y-1 text-[13px]">
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          <span><b style={{ color: 'var(--accent)' }}>●</b> local (can be evidence)</span><span><b style={{ color: TIER.regional.color }}>○</b> regional (context)</span><span><b style={{ color: TIER.distant.color }}>○</b> distant (context)</span><span>dashed edge = no reading in the last 3 h</span>
        </div>
        <p>Bearings are true; distance uses a compressed (square-root) scale so near and far stations fit in one picture. Station positions are as reported by OpenAQ.{g.ground.coordsVerified ? '' : ' The ground position is a placeholder, not a verified location.'}</p>
      </figcaption>
    </figure>
  );
}

function Row({ item, nowMs, maxAgeMin, hover, setHover }: { item: Item; nowMs: number; maxAgeMin: number; hover: string | null; setHover: (id: string | null) => void }) {
  const { s, n } = item;
  const a = ageMin(s, nowMs), st = statusOf(s, nowMs, maxAgeMin), t = TIER[s.tier];
  const ctx = s.tier !== 'local' || !!s.duplicateOf;
  return (
    <li onMouseEnter={() => setHover(s.stationId)} onMouseLeave={() => setHover(null)}
      className="grid grid-cols-[2.2rem_minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 py-5 transition-colors"
      style={{ borderTop: '1px solid var(--line)', background: hover === s.stationId ? 'rgba(143,211,244,.05)' : undefined, opacity: s.duplicateOf ? 0.55 : 1 }}>
      <span className="mt-0.5 grid h-8 w-8 place-items-center rounded-full text-sm font-bold" style={s.tier === 'local' ? { background: t.color, color: '#061226' } : { border: `1.5px solid ${t.color}`, color: t.color }} aria-hidden>{n ?? '·'}</span>
      <div className="min-w-0">
        <div className="text-base font-medium leading-snug">{s.name}</div>
        <div className="muted mt-0.5 text-sm">{classLabel(s.sensorClass)}{s.provider ? ` · ${s.provider}` : ''}</div>
        <div className="muted mt-2 text-sm">{s.obsUtc ? <>Measured {istOf(s.obsUtc)} <span style={{ color: 'var(--faint)' }}>· {s.obsUtc.slice(11, 16)} UTC</span></> : 'No measurement time'}</div>
      </div>
      <div className="text-right">
        {s.value != null ? <div className="serif tnum text-3xl leading-none" style={{ color: ctx ? 'var(--muted)' : 'var(--text)' }}>{fmt(s.value)}<span className="muted ml-1 text-sm" style={{ fontFamily: 'var(--sans)' }}>µg/m³</span></div> : <div className="muted text-xl">—</div>}
        <div className="tnum mt-2 text-sm">{fmt(s.distKm, 1)} km away</div>
        <div className="tnum text-sm" style={{ color: a != null && a > 180 ? 'var(--abstain)' : 'var(--muted)' }}>{a != null ? `${fmtAgeLong(a)} old` : ''}</div>
      </div>
      <div className="col-start-2 col-end-4 mt-1 flex items-center gap-2 text-[13px]" style={{ color: TONE[st.tone] }}>
        {st.tone === 'ctx' && <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><circle cx="8" cy="8" r="6" /><path d="M3.8 12.2 12.2 3.8" /></svg>}
        {st.tone === 'ok' && <span className="pulse-dot" aria-hidden />}
        <span>{st.text}</span>
      </div>
    </li>
  );
}

/**
 * Regional context for one ground: a map plus the stations grouped LOCAL / REGIONAL / DISTANT.
 * Every row and marker comes from the snapshot (or the API) — nothing here is sample content.
 * Only local stations can be evidence; the other groups are labelled as context in words, symbols and layout.
 */
export function RegionalContext({ g, nowMs, maxAgeMin = DEFAULT_CONFIG.maxAgeMin }: { g: LiveGroundSnapshot; nowMs: number; maxAgeMin?: number }) {
  const [hover, setHover] = useState<string | null>(null);
  const groups = useMemo(() => {
    let n = 0;
    return (['local', 'regional', 'distant'] as Tier[]).map((tier) => ({
      tier, items: g.stations.filter((s) => s.tier === tier).sort((a, b) => a.distKm - b.distKm).map((s): Item => ({ s, n: s.duplicateOf ? null : ++n })),
    }));
  }, [g]);
  const all = groups.flatMap((x) => x.items);
  if (!all.length) return <p className="muted text-sm">No PM2.5 stations were found within {TIER_LIMITS.distantKm} km of this ground.</p>;
  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-14">
      <div className="lg:sticky lg:top-6 lg:self-start"><GeoMap g={g} items={all} nowMs={nowMs} hover={hover} setHover={setHover} /></div>
      <div className="space-y-12">
        {groups.map(({ tier, items }) => {
          const t = TIER[tier];
          return (
            <section key={tier} aria-label={`${t.label} stations`}>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className="serif text-2xl" style={{ color: tier === 'local' ? 'var(--text)' : t.color }}>{t.label}</h3>
                <span className="muted text-sm">{t.range} · {items.length} station{items.length === 1 ? '' : 's'}</span>
                {tier !== 'local' && <span className="chip ml-auto" style={{ color: 'var(--abstain)' }}>CONTEXT ONLY</span>}
                {tier === 'local' && <span className="chip ml-auto" style={{ color: 'var(--accent)' }}>CAN BE EVIDENCE</span>}
              </div>
              <p className="muted mt-2 max-w-xl text-sm">{t.blurb}</p>
              {items.length ? <ul className="mt-4">{items.map((it) => <Row key={it.s.stationId} item={it} nowMs={nowMs} maxAgeMin={maxAgeMin} hover={hover} setHover={setHover} />)}</ul>
                : <p className="muted mt-4 text-sm">{tier === 'local' ? 'No station within 25 km reported a PM2.5 value.' : `No ${tier} station with a recent PM2.5 value was found.`}</p>}
            </section>
          );
        })}
      </div>
    </div>
  );
}
