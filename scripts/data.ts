/**
 * Builds the datasets behind the four app modes from REAL OpenAQ data.
 *   npm run data           → all three below
 *   npm run data:replay    → "Real Replay — Vellore 2025"   → web/public/replay-vellore-2025.json
 *   npm run data:chennai   → Chennai external validation    → web/public/validation-chennai.json (+ data/CHN/…)
 *   npm run data:live      → live snapshot (local/regional)  → web/public/live-snapshot.json
 * Each step is independent; a failure in one never deletes the output of another. Nothing is ever synthesised.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GroundMeta } from '@fieldwise/engine';
import { markdownReport, observationsCsv, stationsCsv } from '../backend/src/report';
import { requireApi } from './lib/auth';
import { runChennaiValidation } from './lib/chennai';
import { fileCache } from './lib/filecache';
import { buildLiveSnapshot } from './lib/live';
import { buildReplayDataset } from './lib/replay-build';

const cmd = process.argv[2] ?? 'all';
if (!['all', 'replay', 'chennai', 'live'].includes(cmd)) { console.error('usage: tsx scripts/data.ts [all|replay|chennai|live]'); process.exit(1); }
const grounds = JSON.parse(readFileSync('infra/grounds.json', 'utf8')) as (GroundMeta & { historyDays?: number })[];
const rc = JSON.parse(readFileSync('scripts/discovery.config.json', 'utf8'));
const primary = grounds.find((g) => g.role === 'primary') ?? grounds[0];
const chennai = grounds.find((g) => g.id === 'CHN');
const api = await requireApi(1100);
const cache = fileCache('data/cache');
const now = Date.now();
const say = (m = '') => console.log(m);
const save = (path: string, body: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, body); say(`  wrote ${path}`); };
let failed = false;

if (cmd === 'all' || cmd === 'replay') {
  say('\n▶ Real Replay — Vellore 2025');
  try {
    const ds = await buildReplayDataset(api, { id: 'vellore-2025', title: 'Real Replay — Vellore 2025', ground: primary, fromMs: Date.UTC(2025, 0, 1), toMs: Date.UTC(2025, 11, 31, 23, 59, 59), nowMs: now, extraLocationIds: rc.extraLocationIds, policy: 'standard', cache, log: say });
    const json = JSON.stringify(ds);
    save('web/public/replay-vellore-2025.json', json); save('data/replay-vellore-2025.json', json);
    const n = Object.values(ds.series).reduce((a, s) => a + s.length, 0);
    say(`  ${ds.sites.length} distinct site(s), ${n} retained hourly records, ${Object.values(ds.excluded).reduce((a, s) => a + s.length, 0)} excluded by QC; ${ds.meta.periodFromUtc.slice(0, 10)} → ${ds.meta.periodToUtc.slice(0, 10)}`);
    for (const note of ds.meta.notes) say(`  • ${note}`);
  } catch (e) { failed = true; console.error(`✗ replay failed: ${(e as Error).message}`); }
}

if (cmd === 'all' || cmd === 'chennai') {
  say('\n▶ Chennai external validation');
  if (!chennai) { failed = true; console.error('✗ no CHN ground in infra/grounds.json'); }
  else try {
    const run = await runChennaiValidation(api, { ground: chennai, nowMs: now, cache, log: say });
    const d = run.discovery;
    save('data/CHN/openaq-discovery-report.json', JSON.stringify({ ...d, allObservationRows: undefined, selectedObservations: undefined, rawHourly: undefined }, null, 2));
    save('data/CHN/openaq-discovery-report.md', markdownReport(d)); save('data/CHN/openaq-stations.csv', stationsCsv(d)); save('data/CHN/openaq-observations.csv', observationsCsv(d));
    if (!run.output) say(`  NOT VALIDATED: ${run.refusal}`);
    else {
      const body = JSON.stringify(run.output, null, 2);
      save('data/CHN/validation-chennai.json', body); save('web/public/validation-chennai.json', body);
      say(`  suitability (fresh): ${run.output.suitability.classification.toUpperCase()} — ${run.output.suitability.distinctSites} sites, ${run.output.suitability.alignedHours3} aligned hours, train ${run.output.suitability.trainAligned} / test ${run.output.suitability.testAligned}`);
      for (const r of run.output.results) {
        const v = r.validation?.calibratedParamsOnTest;
        say(`  [${r.policy}] retained ${r.counts.retained}/${r.counts.input} (flagged ${r.counts.flaggedRetained}, excluded ${r.counts.excluded}, staggered ${r.counts.staggeredDropped}) → ` + (v ? `MAE ${v.metrics.mae?.toFixed(2)} RMSE ${v.metrics.rmse?.toFixed(2)} bias ${v.metrics.bias?.toFixed(2)} coverage ${((v.metrics.coverage ?? 0) * 100).toFixed(0)}% | nearest-station MAE ${v.baselineMetrics.mae?.toFixed(2)}` : r.skipped));
      }
    }
  } catch (e) { failed = true; console.error(`✗ chennai validation failed: ${(e as Error).message}`); }
}

if (cmd === 'all' || cmd === 'live') {
  say('\n▶ Live snapshot (local / regional / distant)');
  try {
    const snap = await buildLiveSnapshot(api, grounds, now, say);
    save('web/public/live-snapshot.json', JSON.stringify(snap, null, 2));
    for (const g of snap.grounds) {
      const loc = g.stations.filter((s) => s.tier === 'local');
      const newest = loc.filter((s) => s.obsUtc).sort((a, b) => Date.parse(b.obsUtc as string) - Date.parse(a.obsUtc as string))[0];
      say(`  ${g.ground.id}: ${loc.length} local station(s); freshest local observation: ${newest ? `${newest.name} at ${newest.obsUtc} (${((now - Date.parse(newest.obsUtc as string)) / 3.6e6).toFixed(1)} h old)` : 'none'}; ${g.stations.length - loc.length} regional/distant for context`);
    }
  } catch (e) { failed = true; console.error(`✗ live snapshot failed: ${(e as Error).message}`); }
}
say(`\nAPI requests this run: ${api.requests} · retries: ${api.retries} · failed requests: ${api.failures.length}`);
for (const f of api.failures.slice(0, 10)) say(`  ✗ ${f.status} ${f.kind} ${f.path}: ${f.message}`);
process.exit(failed ? 1 : 0);
