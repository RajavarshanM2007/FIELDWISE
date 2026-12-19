/**
 * ONE COMMAND:  npm run spike            (optional:  -- --days 30   -- --no-cache)
 *
 * Automatic OpenAQ discovery + validation preparation, run SEPARATELY for each ground in infra/grounds.json so that stations
 * from different cities are never pooled into one analysis:
 *   authenticate → discover stations (1/5/10/25 km) → sensors & metadata → latest readings (original timestamps) →
 *   hourly history (chunked, retried) with quality control → CSV/JSON/Markdown reports → suitability → real validation if suitable.
 * Output: the primary ground writes to data/, every other ground to data/<GROUND_ID>/.
 *
 * Needs OPENAQ_API_KEY (never printed, logged, cached or committed). Heavier dataset builds: npm run data.
 */
import { readFileSync } from 'node:fs';
import type { DiscoveryConfig } from '../backend/src/discovery';
import { requireApi } from './lib/auth';
import { fileCache } from './lib/filecache';
import { runPipeline } from './lib/pipeline';

const args = process.argv.slice(2);
const argVal = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const rc = JSON.parse(readFileSync('scripts/discovery.config.json', 'utf8'));
const grounds = JSON.parse(readFileSync('infra/grounds.json', 'utf8')) as any[];
if (!grounds.length || grounds.some((g) => !Number.isFinite(Number(g.lat)) || !Number.isFinite(Number(g.lon)))) { console.error('infra/grounds.json must list grounds with numeric lat/lon.'); process.exit(1); }

const api = await requireApi(1000);
const cache = args.includes('--no-cache') ? undefined : fileCache('data/cache');
for (const g of grounds) {
  const primary = g.role === 'primary' || grounds.length === 1;
  console.log(`\n══════ ${g.id} — ${g.name}${g.coordsVerified === false ? '  (coordinates NOT verified)' : ''} ══════`);
  const cfg: DiscoveryConfig = {
    grounds: [{ id: String(g.id), name: String(g.name), lat: Number(g.lat), lon: Number(g.lon) }], radiiKm: rc.radiiKm, extraLocationIds: primary ? rc.extraLocationIds : [],
    historyDays: Number(argVal('--days') ?? g.historyDays ?? rc.historyDays), maxExpandedWindows: rc.maxExpandedWindows, nowMs: Date.now(),
  };
  try { await runPipeline(api, cfg, { dataDir: primary ? 'data' : `data/${g.id}`, cache, say: (m = '') => console.log(m) }); }
  catch (e) { console.error(`✗ Pipeline for ${g.id} aborted: ${(e as Error).message}`); process.exitCode = 1; }
}
