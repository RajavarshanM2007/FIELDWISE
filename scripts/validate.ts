/**
 * Re-runs the validation on the REAL history written by `npm run spike` (data/history.json).
 * `npm run spike` already does this automatically; use this to re-run without refetching.
 * Refuses simulated/modified data and refuses to run with fewer than 3 stations.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Observation } from '@fieldwise/engine';
import { NotRealDataError, runRealValidation } from './lib/validation';

if (!existsSync('data/history.json')) { console.error('data/history.json not found. Run `npm run spike` first.'); process.exit(2); }
const history = JSON.parse(readFileSync('data/history.json', 'utf8')) as Observation[];
try {
  const out = runRealValidation(history, { classification: 'suitable' });
  if (!out.ran) { console.error(out.note); process.exit(4); }
  mkdirSync('web/public', { recursive: true });
  writeFileSync('data/validation.json', JSON.stringify(out.output, null, 2));
  writeFileSync('web/public/validation.json', JSON.stringify(out.output, null, 2));
  console.log(out.headline + '\nWrote data/validation.json and web/public/validation.json');
} catch (e) {
  if (e instanceof NotRealDataError) { console.error(e.message); process.exit(3); }
  throw e;
}
