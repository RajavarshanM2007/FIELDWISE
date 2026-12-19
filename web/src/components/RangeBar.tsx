import type { Config, Estimate, Verdict } from '@fieldwise/engine';
import { VERDICT_STYLE, label } from './ui';

/**
 * The core picture: where each station's reading falls (with its own error whisker), the combined interval,
 * and the threshold line. A judge can see "agree and clear of the line" vs "disagree and straddling" at a glance.
 */
export function RangeBar({ est, cfg, verdict }: { est: Estimate; cfg: Config; verdict: Verdict }) {
  const W = 760, padL = 16, padR = 16;
  const nRows = Math.min(6, est.used.length);
  const trackY = 34 + nRows * 22;
  const maxVal = Math.max(cfg.threshold * 1.8, ...est.used.map((u) => u.obs.value + 2 * u.sigma), (est.hi ?? 0) * 1.1, 80);
  const x = (v: number) => padL + (Math.max(0, Math.min(maxVal, v)) / maxVal) * (W - padL - padR);
  const color = VERDICT_STYLE[verdict].color;
  const ticks = Array.from({ length: 6 }, (_, i) => Math.round((maxVal * i) / 5 / 10) * 10);
  const rows = est.used.slice(0, 6);

  return (
    <div className="overflow-x-auto"><svg viewBox={`0 0 ${W} ${trackY + 52}`} className="w-full" style={{ minWidth: 620 }} role="img"
      aria-label={`Estimate ${est.mean?.toFixed(0)} with range ${est.lo?.toFixed(0)} to ${est.hi?.toFixed(0)} against a threshold of ${cfg.threshold}`}>
      {/* station readings with ±sigma whiskers */}
      {rows.map((u, i) => {
        const y = 18 + i * 22;
        return (
          <g key={u.obs.stationId}>
            <line x1={x(u.obs.value - u.sigma)} x2={x(u.obs.value + u.sigma)} y1={y} y2={y} stroke="var(--muted)" strokeWidth={2} opacity={0.6} />
            <circle cx={x(u.obs.value)} cy={y} r={4 + u.weight * 6} fill={u.obs.modified ? 'var(--sim)' : 'var(--accent)'} />
            <text x={Math.min(x(u.obs.value + u.sigma) + 8, W - 150)} y={y + 4} fontSize={12} fill="var(--muted)">{label(u.obs)} · {u.obs.value.toFixed(0)}</text>
          </g>
        );
      })}
      {/* track */}
      <rect x={padL} y={trackY} width={W - padL - padR} height={14} rx={7} fill="var(--panel2)" stroke="var(--line)" />
      {est.lo != null && est.hi != null && (
        <rect className="pop" key={`${est.lo}-${est.hi}`} x={x(est.lo)} y={trackY - 3} width={Math.max(4, x(est.hi) - x(est.lo))} height={20} rx={10} fill={color} opacity={0.35} stroke={color} />
      )}
      {est.mean != null && <line x1={x(est.mean)} x2={x(est.mean)} y1={trackY - 8} y2={trackY + 22} stroke={color} strokeWidth={3} strokeLinecap="round" />}
      {/* threshold */}
      <line x1={x(cfg.threshold)} x2={x(cfg.threshold)} y1={8} y2={trackY + 30} stroke="var(--text)" strokeDasharray="5 4" opacity={0.85} />
      <text x={x(cfg.threshold) + 6} y={trackY + 44} fontSize={11} fill="var(--text)">threshold {cfg.threshold} µg/m³</text>
      {ticks.map((t) => (
        <text key={t} x={x(t)} y={trackY + 44} fontSize={10} fill="var(--muted)" textAnchor="middle" opacity={Math.abs(x(t) - x(cfg.threshold)) < 60 ? 0 : 1}>{t}</text>
      ))}
    </svg></div>
  );
}
