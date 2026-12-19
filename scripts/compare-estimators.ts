// Compares the original estimator (weightBasis 'own') with the 'common' variant with NO tuning.
// Independent window = the first 70% of the Chennai period (not the holdout that exposed the bias).
import { readFileSync } from 'node:fs';
import { backtest, summarize, withConfig, DEFAULT_CONFIG } from '../engine/src/index';
const hist = JSON.parse(readFileSync('data/CHN/history.json', 'utf8'));
const ts = hist.map((o: any) => Date.parse(o.timestamp));
const from = Math.min(...ts), to = Math.max(...ts), split = from + (to - from) * 0.7;
const seg: Record<string, [number, number]> = { 'EARLIER 70% (independent)': [from, split], 'LAST 30% (original holdout, seen)': [split, to] };
for (const [name, [a, b]] of Object.entries(seg)) {
  console.log('\n' + name);
  for (const het of ['multiplicative', 'additive'] as const) for (const wb of ['own', 'common'] as const) {
    const cfg = withConfig({ weightBasis: wb, heterogeneity: het }, DEFAULT_CONFIG);
    const s = summarize(backtest(hist, cfg, { fromMs: a, toMs: b }), cfg);
    const m = s.metrics, d = s.decision;
    console.log(`${het.padEnd(15)} ${wb.padEnd(7)} n=${m.n} MAE=${m.mae!.toFixed(2)} RMSE=${m.rmse!.toFixed(2)} bias=${m.bias!.toFixed(2)} cov=${(m.coverage!*100).toFixed(1)}% abstain=${(d.abstainRate!*100).toFixed(1)}% acc=${(d.engineAccuracyOnDecided!*100).toFixed(1)}% wrongGO=${d.wrongGo} wrongNOGO=${d.wrongNoGo} | baseline MAE=${s.baselineMetrics.mae!.toFixed(2)}`);
  }
}
