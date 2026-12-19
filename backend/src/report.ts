import type { DiscoveryResult, SensorRecord } from './discovery';

/** CSV cell: quote when needed, and neutralise spreadsheet formula injection (names come from an external API). */
export function csvCell(v: unknown): string {
  if (v == null) return '';
  let s = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : Array.isArray(v) ? v.join('; ') : String(v);
  if (/^[=+\-@\t\r]/.test(s) && typeof v === 'string') s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (header: string[], rows: unknown[][]) => [header.join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n') + '\n';

export function stationsCsv(r: DiscoveryResult): string {
  const gIds = r.config.grounds.map((g) => g.id);
  const header = ['locationId', 'locationName', 'sensorId', 'parameter', 'units', 'lat', 'lon', 'provider', 'owner', 'isMonitor', 'isMobile', 'instrumentClass', 'classBasis', 'instruments', 'otherSensors',
    ...gIds.map((g) => `distKm_${g}`), 'nearestGround', 'nearestKm', 'explicitlyInspected', 'datetimeFirstUtc', 'datetimeLastUtc', 'latestValue', 'latestObsUtc', 'latestObsIST', 'latestAgeHours', 'latestProblem',
    'has24h', 'has7d', 'has30d', 'status', 'nativeCadenceMin', 'validationEligible', 'ineligibleReason'];
  const rows: unknown[][] = r.sensors.map((s) => [
    s.locationId, s.locationName, s.sensorId, s.parameter, s.units, s.lat, s.lon, s.provider, s.owner, s.isMonitor, s.isMobile, s.instrumentClass, s.classBasis, s.instruments, s.otherSensors.map((o) => `${o.parameter}:${o.sensorId}`),
    ...gIds.map((g) => (s.distancesKm[g] == null ? '' : +(s.distancesKm[g] as number).toFixed(3))), s.nearestGroundId, s.nearestKm == null ? '' : +s.nearestKm.toFixed(3), s.explicitlyInspected,
    s.datetimeFirstUtc, s.datetimeLastUtc, s.latest?.value, s.latest?.obsUtc, s.latest?.obsIst, s.latest?.ageHours == null ? '' : +s.latest.ageHours.toFixed(2), s.latest?.problem,
    s.has24h, s.has7d, s.has30d, s.status, s.nativeCadenceMin, s.validationEligible, s.ineligibleReason,
  ]);
  for (const l of r.locationsWithoutPm25) rows.push([l.id, l.name, '', 'no-pm25-sensor', '', '', '', '', '', '', '', '', '', '', l.parameters, ...gIds.map(() => ''), '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'no-pm25-sensor', '', false, 'location has no PM2.5 sensor']);
  return csv(header, rows);
}

export function observationsCsv(r: DiscoveryResult): string {
  return csv(['window', 'stationKey', 'locationId', 'sensorId', 'parameter', 'value', 'units', 'periodFromUtc', 'periodToUtc', 'obsTimeUtc', 'obsTimeIST', 'aggregation', 'percentCoverage', 'provenance'],
    r.allObservationRows.map((o) => [o.window, o.stationKey, o.locationId, o.sensorId, o.parameter, o.value, o.units, o.periodFromUtc, o.periodToUtc, o.obsTimeUtc, o.obsTimeIst, o.aggregation, o.percentCoverage, o.provenance]));
}

const f = (n: number | null | undefined, d = 1) => (n == null || !Number.isFinite(n) ? '—' : n.toFixed(d));
const ageText = (h: number | null) => (h == null ? '—' : h < 48 ? `${h.toFixed(1)} h` : h < 24 * 90 ? `${(h / 24).toFixed(1)} d` : `${(h / 24 / 365).toFixed(1)} y`);
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function markdownReport(r: DiscoveryResult, validation?: { ran: boolean; note: string; summary?: string }): string {
  const L: string[] = [];
  const S = r.summary;
  L.push('# OpenAQ discovery report', '', `Generated ${r.generatedAtUtc} · ${r.apiRequests} API request(s) · all numbers below come from OpenAQ API responses (no synthetic data).`, '');
  L.push('## Verdict', '');
  const sel = r.selectedWindow;
  L.push(sel ? `**Real-data backtest suitability: ${sel.assessment.classification.toUpperCase()}** (window \`${sel.label}\`: ${sel.fromUtc.slice(0, 10)} → ${sel.toUtc.slice(0, 10)})` : '**Real-data backtest suitability: INSUFFICIENT** (no data window could be assessed)', '');
  for (const x of sel?.assessment.reasons ?? ['No PM2.5 data could be retrieved.']) L.push(`- ${x}`);
  if (validation) L.push('', `Validation: ${validation.note}${validation.summary ? `\n\n${validation.summary}` : ''}`);
  if (sel?.label === 'historical-overlap') L.push('', '> The selected window is **historical**, chosen because it is the period in which the most sensors overlapped. It may not represent current conditions or current station coverage.');

  L.push('', '## Station summary (PM2.5 sensors)', '', '| Station | Distance (nearest ground) | Sensor type | Latest PM2.5 | Last reported (UTC / IST) | Data status |', '|---|---|---|---|---|---|');
  const sorted = [...r.sensors].sort((a, b) => (a.nearestKm ?? 1e9) - (b.nearestKm ?? 1e9));
  for (const s of sorted) {
    const lv = s.latest?.value != null ? `${f(s.latest.value)} ${s.units}` : `— (${s.latest?.problem ?? 'n/a'})`;
    const when = s.latest?.obsUtc ? `${s.latest.obsUtc.replace('T', ' ').slice(0, 16)} UTC / ${s.latest.obsIst?.slice(0, 16)} IST (${ageText(s.latest.ageHours)} ago)` : s.datetimeLastUtc ? `no valid latest; sensor's last date ${s.datetimeLastUtc.slice(0, 10)}` : '—';
    L.push(`| ${cell(s.locationName)}${s.explicitlyInspected ? ' ★' : ''} (id ${s.locationId}) | ${s.nearestKm == null ? '—' : `${f(s.nearestKm, 2)} km (${s.nearestGroundId})`} | ${s.instrumentClass}${s.isMobile ? ', mobile' : ''} | ${cell(lv)} | ${cell(when)} | ${s.status} |`);
  }
  L.push('', '★ = explicitly inspected location. Sensor type is taken from OpenAQ\'s `isMonitor` metadata; `unknown` means OpenAQ does not say.', '');

  L.push('## Coverage analysis', '', `- Monitoring locations discovered: **${S.locations}** (${r.locationsWithoutPm25.length} have no PM2.5 sensor${r.locationsSkippedNoCoordinates.length ? `, ${r.locationsSkippedNoCoordinates.length} lack coordinates` : ''})`,
    `- PM2.5 sensors: **${S.pm25Sensors}** — reference (metadata-confirmed): **${S.referenceSensors}**, low-cost/non-reference (metadata-confirmed): **${S.lowCostSensors}**, class unknown: **${S.unknownClassSensors}**`,
    `- Reporting within 3 h: **${S.live}** · within 24 h: **${S.recent24h}** · within 7 d: **${S.reporting7d}** · within 30 d: **${S.reporting30d}**`,
    `- Stale (last data older than 24 h): **${S.stale}** · no usable readings: **${S.noReadings}** · eligible for validation: **${S.eligibleForValidation}**`, '');
  for (const c of r.coverage) {
    L.push(`### ${c.name} (${c.groundId})`, '', '| Radius | Locations | PM2.5 sensors |', '|---|---|---|');
    for (const k of Object.keys(c.locationsByRadius)) L.push(`| ${k} | ${c.locationsByRadius[k]} | ${c.pm25SensorsByRadius[k]} |`);
    L.push('', `Nearest PM2.5 sensor: ${c.nearestPm25 ? `${cell(c.nearestPm25.name)} at ${c.nearestPm25.km} km` : 'none'} · nearest reporting within 24 h: ${c.nearestReporting24h ? `${cell(c.nearestReporting24h.name)} at ${c.nearestReporting24h.km} km` : '**none**'}`, '');
  }

  L.push('## Historical availability', '');
  for (const w of r.windows) {
    L.push(`### Window \`${w.label}\`: ${w.fromUtc.slice(0, 10)} → ${w.toUtc.slice(0, 10)} — ${w.assessment.classification}`, '', '| Sensor | Sensor date range | Records | Hourly completeness | Median gap | Gaps >3 h (longest) | Dups dropped / conflicting | QC retained / flagged / excluded | Native cadence | Notes |', '|---|---|---|---|---|---|---|---|---|---|');
    for (const s of r.sensors) {
      const x = s.windows.find((q) => q.label === w.label);
      if (!x) continue;
      const notes = [x.skipped, x.fetchError && `ERROR: ${x.fetchError}`, x.truncated && 'truncated', x.invalidTimestamps && `${x.invalidTimestamps} invalid timestamps`, x.invalidValues && `${x.invalidValues} invalid values`].filter(Boolean).join('; ');
      L.push(`| ${cell(s.locationName)} (${s.key}) | ${s.datetimeFirstUtc?.slice(0, 10) ?? '?'} → ${s.datetimeLastUtc?.slice(0, 10) ?? '?'} | ${x.records} | ${x.completeness == null ? '—' : `${(x.completeness * 100).toFixed(0)}%`} | ${x.medianGapMin == null ? '—' : `${f(x.medianGapMin, 0)} min`} | ${x.gapCount} (${f(x.longestGapHours)} h) | ${x.duplicatesDropped} / ${x.conflictingDuplicates} | ${x.qc ? `${x.qc.retained} / ${x.qc.flaggedRetained} / ${x.qc.excluded + x.qc.staggeredDropped}` : '—'} | ${s.nativeCadenceMin == null ? '—' : `${f(s.nativeCadenceMin, 1)} min`} | ${cell(notes || '')} |`);
    }
    L.push('', `Distinct sites with data: **${w.assessment.distinctSites}** · hours with ≥3 sites reporting: **${w.assessment.alignedHours3}** · ≥2 sites: ${w.assessment.alignedHours2} · aligned span ${f(w.assessment.spanDays)} d · train/test aligned hours: ${w.assessment.trainAligned}/${w.assessment.testAligned}`, '');
    if (w.overlap.length) { L.push('Overlap between stations (hours both reported):', '', '| A | B | Overlap hours | Median \\|A−B\\| µg/m³ | Conflicting hours |', '|---|---|---|---|---|'); for (const o of w.overlap.slice(0, 15)) L.push(`| ${o.a} | ${o.b} | ${o.overlappingHours} | ${f(o.medianAbsDiff)} | ${o.conflictHours} |`); L.push(''); }
  }

  if (r.errors.length) { L.push('## API errors (nothing was silently dropped)', '', '| Step | Target | Kind | Message |', '|---|---|---|---|'); for (const e of r.errors) L.push(`| ${e.step} | ${cell(e.target)} | ${e.kind} | ${cell(e.message)} |`); L.push(''); }
  if (r.apiFailures.length) { L.push('## Failed API requests (after retries)', '', `${r.apiRetries} retr${r.apiRetries === 1 ? 'y' : 'ies'} were performed in total.`, '', '| Path | Params | Status | Kind | Message |', '|---|---|---|---|---|'); for (const f of r.apiFailures) L.push(`| ${f.path} | ${cell(JSON.stringify(f.params))} | ${f.status} | ${f.kind} | ${cell(f.message)} |`); L.push(''); }
  L.push('## Method notes', '', '- Locations: `GET /v3/locations?coordinates=lat,lon&radius=…` at 1, 5, 10 and 25 km (25 km is the API maximum) for every ground; results merged and de-duplicated.',
    '- Latest value: `GET /v3/locations/{id}/latest`; the timestamp shown is the original measurement time from the API, never the retrieval time. A missing or invalid latest value is reported as such, not as zero.',
    '- History: `GET /v3/sensors/{id}/hours` (hourly aggregates, paginated); observation time = end of the averaging hour. Native cadence is estimated from a one-day raw sample.',
    '- Sensor type comes from OpenAQ metadata only (`isMonitor`). Nothing is inferred from appearance or name.',
    '- Site clustering: sensors within 0.5 km count as one site, so co-located twins do not inflate the evidence.', '');
  return L.join('\n');
}

export type { SensorRecord };
