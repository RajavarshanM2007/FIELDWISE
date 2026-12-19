import type { Config, Evaluation, FlipReport } from '@fieldwise/engine';

export const fmt = (n: number | null | undefined, d = 0) => (n == null || !Number.isFinite(n) ? '—' : n.toFixed(d));
export const fmtAge = (min: number) => {
  if (min < 90) return `${Math.round(min)} min`;
  const h = min / 60;
  if (h < 48) return `${h.toFixed(1)} h`;
  const d = h / 24;
  return d < 730 ? `${Math.round(d)} days` : `${(d / 365).toFixed(1)} years`;
};
export const fmtDur = fmtAge;

/** Deterministic plain-language explanation built only from engine outputs (no generative model involved). */
export function explain(ev: Evaluation, cfg: Config): { headline: string; because: string[] } {
  const e = ev.estimate, d = ev.decision;
  const because: string[] = [];
  if (d.verdict === 'GO' || d.verdict === 'NO-GO') {
    const side = d.verdict === 'GO' ? 'below' : 'above';
    return {
      headline: `Estimated PM2.5 ${fmt(e.mean)} µg/m³ — the whole plausible range (${fmt(e.lo)}–${fmt(e.hi)}) sits ${side} your ${cfg.threshold} line.`,
      because: [`${e.used.length} valid observation${e.used.length > 1 ? 's' : ''} used; margin ${fmt(d.margin, 1)} µg/m³ beyond the line.`],
    };
  }
  if (d.reasons.includes('no_valid_observations')) {
    const near = [...e.excluded].filter((x) => x.reason === 'stale' || x.reason === 'too_far').sort((a, b) => a.distKm - b.distKm).slice(0, 3);
    return {
      headline: `No local station has a valid, fresh observation (within ${cfg.maxDistanceKm} km and ${Math.round(cfg.maxAgeMin / 60)} h). Abstaining — the engine will not guess.`,
      because: near.length ? near.map((x) => `${x.obs.name ?? x.obs.stationId} (${fmt(x.distKm, 1)} km) last reported ${fmtAge(Math.max(0, x.ageMin))} ago${x.ageMin > 60 * 24 * 365 * 2 ? ` (≈ ${(x.ageMin / 60 / 24 / 365).toFixed(1)} years)` : ''} — ${x.reason === 'stale' ? 'too old to use' : 'too far'}.`) : ['No station reported any usable reading near this ground.'],
    };
  }
  if (d.reasons.includes('insufficient_coverage')) {
    return { headline: `Only ${e.used.length} valid observation; ${cfg.minObservations} are needed so a single sensor cannot vouch for itself. Abstaining.`, because: [] };
  }
  const avgAge = e.used.reduce((a, u) => a + u.weight * u.ageMin, 0), avgDist = e.used.reduce((a, u) => a + u.weight * u.distKm, 0);
  if (e.tau2 > 0 || e.inflation > 1) because.push(`Stations disagree by more than their error budgets explain, so the range was widened${e.inflation > 1 ? ` (variance ×${fmt(e.inflation, 1)})` : ''}.`);
  if (avgAge > 120) because.push(`Evidence is old (weighted average ${fmtAge(avgAge)}), so its uncertainty has grown.`);
  if (avgDist > 5) because.push(`Evidence is far from the ground (weighted average ${fmt(avgDist, 1)} km).`);
  if (!because.length) because.push('The estimate sits close to the line.');
  return { headline: `Estimate ${fmt(e.mean)} µg/m³, but the plausible range ${fmt(e.lo)}–${fmt(e.hi)} straddles your ${cfg.threshold} line. The evidence cannot support a call.`, because };
}

export function flipSentence(f: FlipReport, nameOf: (id: string) => string): string | null {
  const s = f.smallestSingle;
  if (!s) return f.uniformShift.up != null || f.uniformShift.down != null ? 'No single station can flip this alone; a shift in all readings together could.' : null;
  return `${nameOf(s.stationId)} reading ${s.direction === 'up' ? 'rising' : 'falling'} by ${fmt(s.delta, 1)} µg/m³ → ${s.newVerdict}`;
}
