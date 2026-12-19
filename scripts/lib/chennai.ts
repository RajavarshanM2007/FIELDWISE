import { DEFAULT_CONFIG, validate } from '@fieldwise/engine';
import type { GroundMeta, Observation } from '@fieldwise/engine';
import type { OpenAQ } from '../../backend/src/openaq';
import { cleanHourly, runDiscovery } from '../../backend/src/discovery';
import type { Cache, DiscoveryResult, SiteAssessment } from '../../backend/src/discovery';
import { QC_POLICIES, applyQc } from '../../backend/src/qc';
import type { QcCounts, QcPolicy } from '../../backend/src/qc';
import { assertRealOnly } from './validation';

/**
 * CHENNAI EXTERNAL VALIDATION. Chennai is a different city from Vellore: these results show how well the estimator
 * transfers between real reference stations in a dense network. They say NOTHING about accuracy in Vellore.
 *
 * Method: re-run discovery (fresh suitability, never reused), download hourly history in chunks, apply each QC policy,
 * then run the existing time-aligned leave-one-station-out backtest with a temporal holdout (calibrate on the first 70 %,
 * test on the last 30 %). The primary policy (`standard`) is fixed in advance; the others are reported for comparison.
 */
export interface ChennaiOptions { ground: GroundMeta & { historyDays?: number }; nowMs: number; cache?: Cache; log?: (m: string) => void; policies?: QcPolicy['id'][]; primary?: QcPolicy['id'] }
export interface PolicyResult {
  policy: QcPolicy['id']; label: string; justification: string[]; counts: { input: number; staggeredDropped: number; excluded: number; retained: number; flaggedRetained: number };
  perSensor: Record<string, QcCounts>; observations: number; stations: number; validation: ReturnType<typeof validate> | null; skipped: string | null;
}
export interface ChennaiOutput {
  label: 'Chennai external validation'; notVellore: true; generatedAtUtc: string; primaryPolicy: QcPolicy['id'];
  ground: GroundMeta; provenance: string;
  dataset: { source: string; window: { fromUtc: string; toUtc: string }; sensors: { key: string; locationId: number; sensorId: number | null; name: string; provider: string | null; lat: number | null; lon: number | null; instrumentClass: string; classBasis: string; downloaded: number }[]; apiRequests: number; apiRetries: number; apiFailures: unknown[]; failedChunks: number };
  suitability: SiteAssessment & { /** share of retained records whose period ends at the most common minute-of-hour (UTC) across all stations; 1 = identical hour alignment */ commonMinuteShare: number | null; commonMinute: number | null };
  results: PolicyResult[];
  caveats: string[];
}
export interface ChennaiRun { output: ChennaiOutput | null; refusal: string | null; discovery: DiscoveryResult }

export async function runChennaiValidation(api: OpenAQ, o: ChennaiOptions): Promise<ChennaiRun> {
  const log = o.log ?? (() => {});
  const ground = o.ground;
  log('Re-running discovery for Chennai…');
  const discovery = await runDiscovery(api, { grounds: [{ id: ground.id, name: ground.name, lat: ground.lat, lon: ground.lon }], radiiKm: [1, 5, 10, 25], extraLocationIds: [], historyDays: ground.historyDays ?? 60, maxExpandedWindows: 0, nowMs: o.nowMs, qcPolicy: o.primary ?? 'standard' }, o.cache, log);
  const w = discovery.windows[0];
  if (!w) return { output: null, refusal: 'No data window could be assessed.', discovery };
  if (w.assessment.classification === 'insufficient') return { output: null, refusal: `Fresh suitability check says INSUFFICIENT: ${w.assessment.reasons.join(' ')}`, discovery };

  const eligible = discovery.sensors.filter((s) => s.validationEligible);
  const results: PolicyResult[] = [];
  const minuteCounts = new Map<number, number>(); let total = 0;
  for (const id of o.policies ?? (['raw', 'lenient', 'standard', 'strict'] as const)) {
    const pol = QC_POLICIES[id];
    const obs: Observation[] = [];
    const perSensor: Record<string, QcCounts> = {};
    const sum = { input: 0, staggeredDropped: 0, excluded: 0, retained: 0, flaggedRetained: 0 };
    for (const s of eligible) {
      const raw = discovery.rawHourly[s.key] ?? [];
      const q = applyQc(cleanHourly(raw, o.nowMs, 3).points, pol);
      perSensor[s.key] = q.counts;
      for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += (q.counts as any)[k];
      for (const p of q.retained) {
        obs.push({ stationId: s.key, name: s.locationName, lat: s.lat as number, lon: s.lon as number, value: p.value, timestamp: new Date(p.ms).toISOString(), sensorClass: s.instrumentClass, provenance: 'replay', source: `openaq:${s.provider ?? 'unknown'}`, cadenceMin: 60 });
        if (id === (o.primary ?? 'standard')) { total++; const mi = new Date(p.ms).getUTCMinutes(); minuteCounts.set(mi, (minuteCounts.get(mi) ?? 0) + 1); }
      }
    }
    assertRealOnly(obs);
    const stations = new Set(obs.map((x) => x.stationId)).size;
    log(`  policy ${id}: ${obs.length} observations from ${stations} stations → backtest…`);
    const validation = stations >= 3 ? validate(obs, DEFAULT_CONFIG, 0.7, { stepMin: 60 }) : null;
    results.push({ policy: id, label: pol.label, justification: pol.justification, counts: sum, perSensor, observations: obs.length, stations, validation, skipped: validation ? null : 'fewer than 3 stations after QC' });
  }

  const modal = [...minuteCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const times = discovery.allObservationRows.map((r) => Date.parse(r.obsTimeUtc));
  const output: ChennaiOutput = {
    label: 'Chennai external validation', notVellore: true, generatedAtUtc: new Date(o.nowMs).toISOString(), primaryPolicy: o.primary ?? 'standard', ground,
    provenance: 'replay (real historical OpenAQ hourly aggregates, CPCB/TNPCB reference monitors in Chennai)',
    dataset: {
      source: 'OpenAQ v3 /sensors/{id}/hours', window: { fromUtc: w.fromUtc, toUtc: w.toUtc },
      sensors: eligible.map((s) => ({ key: s.key, locationId: s.locationId, sensorId: s.sensorId, name: s.locationName, provider: s.provider, lat: s.lat, lon: s.lon, instrumentClass: s.instrumentClass, classBasis: s.classBasis, downloaded: (discovery.rawHourly[s.key] ?? []).length })),
      apiRequests: discovery.apiRequests, apiRetries: discovery.apiRetries, apiFailures: discovery.apiFailures, failedChunks: discovery.sensors.flatMap((s) => s.windows).reduce((n, x) => n + x.failedChunks, 0),
    },
    suitability: { ...w.assessment, commonMinute: modal ? modal[0] : null, commonMinuteShare: modal && total ? modal[1] / total : null },
    results,
    caveats: [
      'This is CHENNAI validation. It does not validate FIELDWISE in Vellore, where only two physical monitoring sites exist.',
      'ESTIMATOR HISTORY: the first version weighted each reading by an error that grew with the reading itself, which biased it LOW (about −7.5 µg/m³ here; −1 %, −5 %, −11 % in a synthetic check at 10 %, 20 %, 30 % noise). The current default scales every error by one common level instead (weightBasis common). That fix was checked on an earlier window than this holdout, but this holdout is where the bias was first seen, so these numbers are not a blind test of it.',
      'Ground truth is another sensor reading, so errors include that sensor\'s own noise. Agreement with a held-out sensor is not evidence about health outcomes.',
      'Some Chennai station pairs are very close (< 1 km); short-distance performance is therefore optimistic. Read the distance-binned results, not only the overall numbers.',
      'The primary QC policy and the temporal split (70/30) were fixed before running; other policies are shown for comparison and were not used to select results.',
      `Window ${w.fromUtc.slice(0, 10)} → ${w.toUtc.slice(0, 10)} is a single period; seasonal behaviour is not tested.`,
      ...(times.length ? [] : ['No observation rows were produced.']),
    ],
  };
  return { output, refusal: null, discovery };
}
