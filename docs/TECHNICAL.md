# FIELDWISE — Technical notes

Everything here is what the code actually does. Section 7 lists what is **not** verified.

## 1. The question the engine answers
Given the PM2.5 observations near a ground, what decision do they support (GO / NO-GO / ABSTAIN), how fragile is it, what would reverse it, and what one extra measurement would help most? The "line" separating GO from NO-GO is a user setting (default 60 µg/m³). The engine compares an *estimate of PM2.5* to that line. It makes no health claims.

## 2. Estimate (`engine/src/model.ts`)
1. **Validation** – each observation is dropped with an explicit reason: `invalid_value`, `future_timestamp`, `stale` (older than `maxAgeMin`), `too_far` (beyond `maxDistanceKm`), `superseded` (older duplicate from the same station). Dropped readings stay visible in the UI.
2. **Per-observation error σᵢ** – variance is the sum of three independent parts, all scaled by the reading v (PM2.5 variability is multiplicative):
   `σ² = (relErr[class]·v)² + (spaceRel·v)²·km + (timeRel·v)²·hours`, floored at 2 µg/m³.
   Linear growth with distance and age is the simplest variogram-like / random-walk-like assumption. **The default coefficients are uncalibrated starting values**; the UI says so until `calibrate()` has been run on real history.
3. **Combine** – inverse-variance weighted mean. If stations disagree more than their error budgets explain (Cochran's Q > k−1) the interval is widened, never hidden:
   - `multiplicative` (default): all variances × φ = Q/(k−1) (Birge ratio). Relative trust between sources is preserved.
   - `additive`: DerSimonian–Laird τ² added to every variance.

   We switched the default after noticing that additive pooling penalised a co-located reference sensor as heavily as three conflicting low-cost ones (value-of-information for it came out as 0 %). Which model transfers better is an empirical question that `calibrate()` answers on real data (it searches both).
4. **Interval** = mean ± z·√variance (z = 1.96). This is a *model-based* interval. Its true coverage is measured by the backtest, not assumed.

## 3. Decision (`decision.ts`)
`GO` if the interval's upper end ≤ line; `NO-GO` if the lower end ≥ line; otherwise `ABSTAIN`. Also `ABSTAIN` if there are no valid observations or fewer than `minObservations` (default 2: one sensor cannot vouch for itself). `margin` is how far the nearest interval end is from the line.

## 4. Flip analysis (`flip.ts`)
The decision is a deterministic function of the evidence. We search explicit perturbation families and report the smallest flip found in each, plus the minimum over families (`smallestOverall`, an **upper bound** on the true minimum — the full search space is unbounded and we do not claim a global optimum):
- **Single reading** – smallest |δ| on one station (dense scan + bisection, tolerance 0.01 µg/m³). Drives the amber ticks on each slider in the UI.
- **Uniform shift** – the same δ on all readings.
- **Weight-aligned shift** – the mean is linear in readings (mean = Σωᵢvᵢ), so moving along ω is the exact minimum-L2 way to move the *mean*. It is not always the cheapest way to flip the *decision* (a conflicting outlier can widen the interval instead) — both are reported.
- **Sensor removal** – does dropping each station change the verdict?
- **Shelf life** – ages all observations with no new reports and finds when the verdict changes. This comes from the model's age-error growth. It is **not** a recommended recheck interval; each station's *observed* reporting gap (median gap in its stored history) is shown next to it, and `overdue` is flagged only when that cadence is known.

The tests check each reported flip by re-running the engine at, and just below, the reported size, and brute-force the single-reading minimum.

## 5. Value of information (`voi.ts`)
For each candidate new measurement (fresh report from an existing/stale station, or a reference / low-cost reading at the ground) we predict its value under the engine's own model, take 41 grid points across ±3.5σ of that prediction, add each to the evidence, recompute the full estimate and verdict, and weight by the predictive density. Output: a distribution over GO / NO-GO / ABSTAIN *within the model*, and the expected σ afterwards. It ranks what to check next. It is not a probability that conditions are safe.

## 6. Validation (`backtest.ts`, `scripts/validate.ts`)
- **Time-aligned leave-one-station-out**: hourly grid; for each station with a reading within ±30 min, hide it, use only the latest reading at or before that time from every *other* station (no future data), predict, compare.
- **Temporal holdout**: calibrate (grid search of spaceRel, timeRel, error scale, heterogeneity model; objective = Gaussian negative log-likelihood) on the first 70 % of the period, report metrics on the last 30 %.
- **Metrics**: MAE, RMSE, bias, 95 %-interval coverage, grouped by distance of the nearest used station and age of the freshest used observation. Decision-level: abstain rate; accuracy on decided cases vs a "nearest station" baseline on the same cases; counts of wrong GO / wrong NO-GO.
- Truth is another sensor, so errors include that sensor's noise. Agreement with a held-out sensor is **not** evidence about health outcomes.
- `scripts/validate.ts` refuses to run on data containing `simulated` observations or fewer than 3 stations.

## 6b. Automated OpenAQ discovery (`npm run spike`)
`backend/src/discovery.ts` + `scripts/lib/pipeline.ts`: authenticate → locations at 1/5/10/25 km around every ground (+ explicitly inspected IDs) → PM2.5 sensors from metadata (instrument class only from OpenAQ's `isMonitor`; absent ⇒ unknown) → latest observation per sensor with its **original** timestamp → hourly history (`/sensors/{id}/hours`, paginated, retried with exponential backoff) → reports. Suitability is judged on **hours in which ≥3 distinct sites (sensors <0.5 km apart count as one) report simultaneously**, plus enough of them in both halves of the temporal split. If the recent 30 days is not suitable it looks for an earlier window in which more sensors overlapped and labels it `historical-overlap`. Invalid timestamps, invalid values and duplicate records are counted, not silently dropped. Validation refuses anything that is not real.


## 6c. Data modes, QC and regional tiers (see also docs/DATA_FINDINGS.md)
* **Four modes, strictly separated.** `engine/src/modes.ts` decides which real observations may reach the engine: only *local* stations (≤ 25 km) are evidence; regional (≤ 100 km) and distant (≤ 200 km) stations are context only. `liveStatus` claims LIVE only when a local observation's *measurement time* is < 3 h old at view time. Replay evidence is the latest reading ≤ t per site (no future data); outages are not filled in. Any edited reading is relabelled `simulated`.
* **Quality control** (`backend/src/qc.ts`): four named policies (raw, lenient, standard = primary chosen in advance, strict) with explicit thresholds; suspicious values are flagged, and only policy-specified ones excluded; counts reconcile exactly. Compared on Chennai data in DATA_FINDINGS.
* **Chunked download** (`OpenAQ.hoursChunked`): 30-day windows with 1-hour overlap, split-on-timeout, partial results preserved, every failed request logged.
* **Bias fix:** the original estimator scaled each reading's error by its own value and drifted low. The default now scales by a common level (median of the readings): `weightBasis: 'common'`; `'own'` is the preserved original. Checked on a different Chennai window (see DATA_FINDINGS); intervals remain too narrow (≈78 % coverage).

## 7. What is and is not verified
| Item | Status |
|---|---|
| Engine maths, flip-search correctness, VOI, backtest code | Unit-tested |
| Backend logic (ingest, API, store) | Unit-tested against an in-memory store and fixtures with the documented OpenAQ v3 *shapes* |
| OpenAQ client and discovery pipeline against the **live** API | **Not verified** — written from the v3 docs and tested end to end against an in-memory fake; the first run with a real key is the check |
| Real-data validation numbers | **Chennai only** (8 sites, 60 days): measured; ≈0 bias after the fix, but under-coverage (≈78 %). **None for Vellore.** |
| Model parameters | Defaults in the app; calibration on Chennai chose edge-of-grid values (grid too narrow); not tuned for Vellore |
| CDK stack | Synthesizes; **not deployed** from the authoring environment |
| Station density near Vellore | **Measured:** 2 physical sites, none reporting now. Live evidence unavailable; replay and simulation only |

## 8. Data provenance
Every observation carries `provenance`: `measured` (live), `replay` (real historical), `simulated` (synthetic, or edited in the what-if lab). The UI badges it on every reading and on the verdict. Editing a reading in the lab relabels it `simulated`. Modes are never blended without a visible label.

## 9. Architecture
```
EventBridge (rate 30 min) ─▶ Lambda ingest ─▶ OpenAQ v3 API
                                   │
                                   ▼
                            DynamoDB (single table)
                                   ▲
Amplify-hosted React app ─▶ API Gateway (HTTP) ─▶ Lambda api
        │                                          (same engine package)
        └─ runs the same engine in the browser for instant what-if
```
DynamoDB keys: `STATION#<id> / OBS#<measurement-iso>` (TTL 14 d) · `GROUND#<id> / STN#<stationId>` (link) · `GROUND#<id> / DEC#<iso>` (decision audit snapshot, TTL 30 d). Observations are keyed by *measurement* time, so re-ingesting a reading is an idempotent overwrite.

**Why the engine runs in both Lambda and the browser:** the Lambda is the source of truth (and writes the audit trail); the browser runs the identical TypeScript for instant what-if dragging with no network round-trip.

## 10. API
`GET /health` · `GET /grounds` · `GET /grounds/{id}/evidence[?threshold=&maxAgeMin=&maxDistanceKm=]` · `GET /grounds/{id}/decision[?…]` (adds evaluation, flip report, VOI). Overrides are range-checked (400 on nonsense). Errors return a generic `internal_error`; details go to CloudWatch.

## 11. Security and cost
Read-only public API, throttled (20 rps / 40 burst), no user data, no secrets in code (OpenAQ key in SSM Parameter Store SecureString, readable only by the ingest role). On-demand table with TTL. Lambda logs kept one week. `cdk destroy` removes everything.
