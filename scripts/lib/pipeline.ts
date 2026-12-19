import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OpenAQ } from '../../backend/src/openaq';
import { runDiscovery } from '../../backend/src/discovery';
import type { Cache, DiscoveryConfig, DiscoveryResult } from '../../backend/src/discovery';
import { markdownReport, observationsCsv, stationsCsv } from '../../backend/src/report';
import { runRealValidation } from './validation';
import type { ValidationOutcome } from './validation';

export interface PipelineOptions { dataDir: string; /** if given, a successful validation is also copied here as validation.json */ webPublicDir?: string; cache?: Cache; say?: (m?: string) => void }
export interface PipelineOutput { result: DiscoveryResult; validation: ValidationOutcome; files: string[] }

const ageStr = (h: number | null | undefined) => (h == null ? 'no valid reading' : h < 48 ? `${h.toFixed(1)} h old` : h < 24 * 90 ? `${(h / 24).toFixed(1)} days old` : `${(h / 24 / 365).toFixed(1)} years old`);

/** discovery → history.json → (if suitable/partial) real validation → JSON/MD/CSV reports → console summary. */
export async function runPipeline(api: OpenAQ, cfg: DiscoveryConfig, o: PipelineOptions): Promise<PipelineOutput> {
  const say = o.say ?? (() => {});
  mkdirSync(o.dataDir, { recursive: true });
  const files: string[] = [];
  const write = (dir: string, name: string, body: string) => { mkdirSync(dir, { recursive: true }); const p = join(dir, name); writeFileSync(p, body); files.push(p); };

  say('Discovering stations, sensors and data…');
  const result = await runDiscovery(api, cfg, o.cache, (m) => say(m));
  const sel = result.selectedWindow;

  write(o.dataDir, 'history.json', JSON.stringify(result.selectedObservations)); // real hourly data, provenance "replay"
  let validation: ValidationOutcome = { ran: false, note: 'Not run: no data window could be assessed.' };
  if (sel) {
    try {
      validation = runRealValidation(result.selectedObservations, { classification: sel.assessment.classification, windowLabel: sel.label, reasons: sel.assessment.reasons });
      if (validation.ran && validation.output) {
        write(o.dataDir, 'validation.json', JSON.stringify(validation.output, null, 2));
        if (o.webPublicDir) write(o.webPublicDir, 'validation.json', JSON.stringify(validation.output, null, 2));
      }
    } catch (e) { validation = { ran: false, note: `Validation refused or failed: ${(e as Error).message}` }; }
  }

  const { allObservationRows, selectedObservations: _omit, ...jsonSafe } = result;
  write(o.dataDir, 'openaq-discovery-report.json', JSON.stringify({ ...jsonSafe, observationRows: allObservationRows.length, validation: { ran: validation.ran, note: validation.note, headline: validation.headline ?? null } }, null, 2));
  write(o.dataDir, 'openaq-discovery-report.md', markdownReport(result, { ran: validation.ran, note: validation.note, summary: validation.headline }));
  write(o.dataDir, 'openaq-stations.csv', stationsCsv(result));
  write(o.dataDir, 'openaq-observations.csv', observationsCsv(result));

  // ---- console summary ----
  const S = result.summary;
  const find = (key: string) => result.sensors.find((s) => s.key === key);
  say('\n════════════ SUMMARY ════════════');
  say(`Locations discovered: ${S.locations}   with a PM2.5 sensor: ${result.locationsDiscovered - result.locationsWithoutPm25.length}   PM2.5 sensors: ${S.pm25Sensors}`);
  say(`Instrument class (OpenAQ metadata): reference ${S.referenceSensors}, low-cost/non-reference ${S.lowCostSensors}, unknown ${S.unknownClassSensors}`);
  const live = result.sensors.filter((s) => s.has24h);
  say(`\nReporting within 24 h: ${live.length}${live.length ? '' : '  (none)'}`);
  for (const s of live) say(`  • ${s.locationName} — ${s.latest?.value ?? '?'} ${s.units}, ${ageStr(s.latest?.ageHours)}, ${s.nearestKm?.toFixed(1)} km from ${s.nearestGroundId}`);
  say('\nClosest PM2.5 sensor to each ground:');
  for (const c of result.coverage) {
    const s = c.nearestPm25 ? find(c.nearestPm25.key) : undefined;
    const age = s ? (s.latest?.ageHours ?? (s.datetimeLastUtc ? (cfg.nowMs - Date.parse(s.datetimeLastUtc)) / 3.6e6 : null)) : null;
    say(`  ${c.groundId}: ${c.nearestPm25 ? `${c.nearestPm25.name} (${c.nearestPm25.km} km) — ${ageStr(age)}` : 'none found'}`);
  }
  for (const id of cfg.extraLocationIds) {
    const v = result.sensors.find((s) => s.locationId === id);
    say(v
      ? `\nExplicitly inspected ${id} (${v.locationName}): ${v.latest?.value != null ? `latest ${v.latest.value} ${v.units}, ${ageStr(v.latest.ageHours)}` : `no valid latest reading (${v.latest?.problem})`}; sensor dates ${v.datetimeFirstUtc?.slice(0, 10) ?? '?'} → ${v.datetimeLastUtc?.slice(0, 10) ?? '?'}; status ${v.status}; ${v.validationEligible ? 'eligible for validation' : `not eligible: ${v.ineligibleReason}`}`
      : `\nExplicitly inspected ${id}: no PM2.5 sensor found for this location (or the lookup failed — see report errors).`);
  }
  say(`\nHistory: ${result.allObservationRows.length} real hourly records across ${result.windows.length} window(s)`);
  for (const w of result.windows) say(`  ${w.label} ${w.fromUtc.slice(0, 10)}→${w.toUtc.slice(0, 10)}: ${w.observationCount} records, ${w.assessment.distinctSites} distinct site(s), ${w.assessment.alignedHours3} hours with ≥3 sites → ${w.assessment.classification.toUpperCase()}`);
  say(`\nCan the real-data backtest run?  ${sel ? sel.assessment.classification.toUpperCase() : 'NO'}`);
  for (const r of sel?.assessment.reasons ?? []) say(`  - ${r}`);
  say(`Validation: ${validation.note}`);
  if (validation.headline) say(`  ${validation.headline}`);
  if (result.errors.length) say(`\n⚠ ${result.errors.length} API error(s) were recorded (see the report); nothing was silently dropped.`);
  say(`\nFiles written:\n${files.map((f) => `  ${f.replace(/\\/g, '/')}`).join('\n')}`);
  say(`API requests this run: ${result.apiRequests}`);
  return { result, validation, files };
}
