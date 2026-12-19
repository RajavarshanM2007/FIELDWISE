import { DEFAULT_CONFIG, validate } from '@fieldwise/engine';
import type { Observation } from '@fieldwise/engine';

/**
 * Real-data validation wrapper. It REFUSES anything that is not real historical data:
 * simulated observations, fewer than 3 stations, or too few records produce no result at all (never a fake one).
 */
export class NotRealDataError extends Error {}

export function assertRealOnly(history: Observation[]): void {
  const bad = history.filter((o) => o.provenance === 'simulated' || o.modified).length;
  if (bad) throw new NotRealDataError(`Refusing to validate: ${bad} simulated or modified observation(s) present.`);
  const nonReal = history.filter((o) => o.provenance !== 'replay' && o.provenance !== 'measured').length;
  if (nonReal) throw new NotRealDataError(`Refusing to validate: ${nonReal} observation(s) have unknown provenance.`);
}

export interface ValidationOutcome { ran: boolean; note: string; output?: Record<string, any>; headline?: string }

export function runRealValidation(history: Observation[], ctx: { classification: 'suitable' | 'partial' | 'insufficient'; windowLabel?: string; reasons?: string[] }): ValidationOutcome {
  assertRealOnly(history);
  if (ctx.classification === 'insufficient') return { ran: false, note: 'Not run: real data is insufficient for a leave-one-station-out backtest. No validation results exist.' };
  const stations = new Set(history.map((o) => o.stationId)).size;
  if (stations < 3) return { ran: false, note: `Not run: only ${stations} station(s) in the selected window (need ≥ 3).` };
  const report = validate(history, DEFAULT_CONFIG, 0.7, { stepMin: 60 });
  if (!report) return { ran: false, note: 'Not run: too few observations for a temporal holdout.' };
  const extra: string[] = [];
  if (ctx.classification === 'partial') extra.push('EXPLORATORY: data was only partially suitable (limited aligned hours); treat these numbers as indicative, not conclusive.');
  if (ctx.windowLabel === 'historical-overlap') extra.push('The data window is historical (the period of greatest station overlap), not the present day.');
  const output = {
    generatedAt: new Date().toISOString(), stations, observations: history.length, provenance: 'replay (real historical OpenAQ hourly readings)',
    suitability: { classification: ctx.classification, window: ctx.windowLabel, reasons: ctx.reasons ?? [] }, ...report, notes: [...extra, ...report.notes],
  };
  const m = report.calibratedParamsOnTest.metrics, d = report.calibratedParamsOnTest.decision;
  const pct = (x: number | null) => (x == null ? 'n/a' : `${(x * 100).toFixed(0)}%`);
  return {
    ran: true, output,
    note: `Ran on real data (${ctx.classification}).`,
    headline: `Holdout ${report.test.fromIso.slice(0, 10)} → ${report.test.toIso.slice(0, 10)} (n=${m.n}): MAE ${m.mae?.toFixed(1)}  RMSE ${m.rmse?.toFixed(1)}  bias ${m.bias?.toFixed(1)}  95%-interval coverage ${pct(m.coverage)}  | abstain ${pct(d.abstainRate)}, accuracy when decided ${pct(d.engineAccuracyOnDecided)} vs nearest-station ${pct(d.baselineAccuracyOnSameRows)} | heterogeneity model chosen: ${report.calibratedHeterogeneity}`,
  };
}
