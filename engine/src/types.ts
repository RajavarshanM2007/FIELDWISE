/** Where a number came from. Never mix these silently — the UI shows this on every reading. */
export type Provenance = 'measured' | 'replay' | 'simulated';
export type SensorClass = 'reference' | 'low-cost' | 'unknown';
export type Verdict = 'GO' | 'NO-GO' | 'ABSTAIN';

export interface Observation {
  stationId: string;
  name?: string;
  lat: number;
  lon: number;
  /** PM2.5 in µg/m³ */
  value: number;
  timestamp: string; // ISO-8601 UTC, the measurement time (not the fetch time)
  sensorClass: SensorClass;
  provenance: Provenance;
  source: string; // e.g. "openaq:provider-name" or "scenario:A"
  /** Median gap between this station's reports, estimated from history. Unknown => undefined. */
  cadenceMin?: number;
  /** True if a what-if scenario changed this observation. Modified data is always simulated. */
  modified?: boolean;
}

export interface Ground { id: string; name: string; lat: number; lon: number }

export interface ModelParams {
  /** relative 1-sigma measurement error by sensor class (fraction of reading) */
  relErr: { reference: number; 'low-cost': number; unknown: number };
  /** relative error growth per sqrt(km) between station and ground */
  spaceRel: number;
  /** relative error growth per sqrt(hour) of observation age */
  timeRel: number;
  /** absolute 1-sigma floor in µg/m³ */
  floor: number;
}

export interface Config {
  /** PM2.5 µg/m³ level separating GO from NO-GO. Configurable; not a medical statement. */
  threshold: number;
  /** interval half-width multiplier (1.96 ≈ 95% *if the model were right* — checked by backtest) */
  z: number;
  maxAgeMin: number;
  maxDistanceKm: number;
  /** below this many valid observations the engine abstains */
  minObservations: number;
  params: ModelParams;
  /** how disagreement between stations widens the interval: additive τ² (DerSimonian–Laird) or multiplicative overdispersion (Birge ratio) */
  heterogeneity: 'additive' | 'multiplicative';
  /** true only when params were fitted by backtest on real history */
  calibrated: boolean;
  /** 'own' (original, default): each reading's error scales with its OWN value. 'common': scales with a shared robust level (median of kept readings), so weights no longer depend on each reading's noise (removes the low-reading preference). */
  weightBasis?: 'own' | 'common';
}

export type ExclusionReason = 'invalid_value' | 'future_timestamp' | 'stale' | 'too_far' | 'superseded';

export interface UsedObservation {
  obs: Observation;
  distKm: number;
  ageMin: number;
  sigma: number;
  /** normalised weight in the combined estimate (sums to 1) */
  weight: number;
  overdue: boolean; // age > 2x observed cadence (only when cadence is known)
}
export interface ExcludedObservation { obs: Observation; reason: ExclusionReason; distKm: number; ageMin: number }

export interface Estimate {
  used: UsedObservation[];
  excluded: ExcludedObservation[];
  mean: number | null;
  variance: number | null;
  tau2: number; // additive between-station heterogeneity (0 = none, or multiplicative mode)
  inflation: number; // multiplicative variance inflation φ >= 1 (1 = none, or additive mode)
  lo: number | null;
  hi: number | null;
}

export type AbstainReason = 'no_valid_observations' | 'insufficient_coverage' | 'interval_straddles_threshold';
export interface Decision {
  verdict: Verdict;
  reasons: AbstainReason[];
  /** GO: threshold - hi. NO-GO: lo - threshold. ABSTAIN: -(smallest shift of an interval end needed to clear the threshold) */
  margin: number | null;
}
export interface Evaluation { estimate: Estimate; decision: Decision; config: Config; nowMs: number }
