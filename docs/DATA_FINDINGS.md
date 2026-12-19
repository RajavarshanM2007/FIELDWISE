# FIELDWISE — Data findings

What the real data shows, how it was processed, and what we can and cannot claim. Every number here was produced by the scripts in this repository from OpenAQ API responses (retrieved 2026-12-19); nothing is synthetic unless explicitly labelled. Regenerate with `npm run spike` and `npm run data`.

## 1. Vellore: original discovery

`npm run spike` searched 1, 5, 10 and 25 km around the (placeholder) ground at 12.9692, 79.1559.

| OpenAQ location | PM2.5 sensor | Provider / owner | Distance | Sensor date range | Latest value at discovery |
|---|---|---|---|---|---|
| 358451 Vasanthapuram, Vellore | 2028400 | `caaqm` (legacy) | 7.13 km | 2022-09-13 → 2022-10-31 | 62 µg/m³, 2022-10-31 01:45 UTC |
| 3409349 Vasanthapuram, Vellore | 12237238 | CPCB / TNPCB | 7.13 km | 2025-02-18 → 2025-12-09 | 78 µg/m³, 2025-12-09 06:30 UTC |
| 3409351 VOC Nagar_SIPCOT, Ranipet | 12237255 | CPCB / TNPCB | 16.15 km | 2025-02-18 → 2025-10-31 | 47 µg/m³, 2025-10-31 04:45 UTC |

All three are classified `isMonitor: true` (reference) by OpenAQ. **None has reported for over a year**: the freshest local observation is from 2025-12-09 (≈ 9,000 hours old at the time of the run). There is **no live local evidence for Vellore**.

### Duplicate station investigation
358451 and 3409349 have **identical coordinates** (12.909494, 79.131861). They are two OpenAQ records of one physical station: a legacy `caaqm` record (2022) and the current CPCB record (2025). Their active periods do not overlap (0 overlapping instants), so there are **2 physical sites, not 3**. The pipeline treats sensors within 50 m as one site (replay, live snapshot) and within 0.5 km as one site for the suitability test, and reports the merge.

### Why the first run reported "0 historical records"
The history endpoint was never called: the recent 30-day window does not overlap any sensor's own first/last dates (a control query for the last 30 days returned HTTP 200 with zero records), and the fallback to an older window requires ≥ 3 overlapping sensors. A direct probe afterwards showed the endpoint works and real data exists for 2025 (§2).

## 2. Vellore historical dataset ("Real Replay — Vellore 2025")
Built by `npm run data:replay` from `/v3/sensors/{id}/hours` (hourly aggregates, downloaded in 30-day chunks).

| Site | Hourly records downloaded | Retained after QC | Excluded by QC | Observed cadence |
|---|---|---|---|---|
| Vasanthapuram (3409349 + duplicate 358451) | 5,106 | 4,980 | 126 | ~60 min |
| VOC Nagar_SIPCOT (3409351) | 3,657 | 3,524 | 133 | ~60 min |

Period 2025-02-18 → 2025-12-09. Real outages are preserved: the raw data has 95 gaps over 3 hours for Vasanthapuram (longest 331 h) and 93 for SIPCOT (longest 563 h). Records removed by QC are kept separately in the dataset and drawn as "excluded", so they are not mistaken for outages.

**Two physical sites do not support the three-site leave-one-station-out validation** (each held-out site would have one neighbour, and the engine requires two). No validation is claimed for Vellore.

## 3. API behaviour and limitations
* **Radius search is capped at 25 km.** A live station (Gangineni Cheruvu, Chittoor, APPCB) sits 26.9 km from the placeholder ground and is invisible to a radius search. A bounding-box search (`bbox`) finds regional stations; they are shown as context only (§7).
* **Rate limit:** the API reports 60 requests/minute. The client paces requests (≥ 1 s apart) and retries 429/5xx/408/network errors with exponential backoff, honouring `Retry-After`. No request in the final runs needed a retry.
* **HTTP 408:** a single `/hours` request over 295 days timed out ("try a smaller time frame"). History is now downloaded in 30-day chunks that overlap by one hour (so no boundary record is lost); a failing chunk is split in half and retried; a chunk that still fails is **logged and skipped while every other chunk is kept**. Tests reproduce this.
* **Every failed request** (after retries) is recorded in the discovery report with path, parameters (never the API key), status and kind.
* **Licence metadata:** OpenAQ's `licenses` field is `null` for all three Vellore locations, so we cannot state a licence from the API. Cite OpenAQ and the data providers (CPCB/TNPCB) and check their terms before redistributing data.
* Hourly records carry `percentCoverage` (share of expected samples in the hour); we preserve it. Windows end at minute :30 UTC, i.e. aligned to Indian Standard Time hours (UTC+5:30); this is consistent across stations (share of records at the modal minute: 100 %).

## 4. Quality-control policy
Implemented in `backend/src/qc.ts`; every threshold is a field of a named policy. **Structural problems** are handled first and counted: unparseable/future timestamps, non-finite or negative values (a negative concentration is impossible and the engine rejects it), exact duplicate records. Then:

| Rule | raw | lenient | standard (primary) | strict |
|---|---|---|---|---|
| Staggered half-hour windows → one record per hour | no | yes | yes | yes |
| Exclude if coverage below | — | — | **50 %** | **75 %** |
| Flag high value at ≥ | 500 | 500 | 500 | 500 |
| Exclude *isolated* high spike (≥ 3× the median of other readings within ±3 h) | no | no | **yes** | yes |
| Exclude *every* high value | no | no | no | **yes** |
| Flag runs of ≥ 6 identical non-zero values | flag | flag | flag | **exclude** |

**Justifications.** Coverage < 50 % means an hourly value rests on fewer than half its expected samples (the data contain hours built from one of four samples, 25 %). 500 µg/m³ is about twice the top (250 µg/m³) "severe" PM2.5 breakpoint of India's AQI, so such values are flagged for scrutiny — but real extreme episodes last several hours while instrument artefacts are usually single readings, hence *only isolated* spikes are excluded under the standard policy, and sustained episodes are kept. Frozen-sensor runs are flagged but kept because identical low values can occur in clean air. The strict policy exists to show how much the conclusions depend on these choices. **The primary policy (standard) was fixed before the validation was run.**

Accounting is exact: *input = staggered-dropped + excluded + retained* (tested for every policy).

## 5. Chennai external validation
Chennai is a **different city**. It is used because it has a dense CPCB/TNPCB network, so the method can be tested on real data. It says nothing about accuracy in Vellore.

**Method** (`npm run data:chennai`): re-run discovery for the Chennai demo ground (fresh suitability, never reused) → download 60 days of hourly history (2026-10-20 → 2026-12-19) → apply each QC policy → existing time-aligned leave-one-station-out backtest (hide a station; predict from the others using only readings at or before that hour; no future data) with a **temporal holdout**: calibrate on the first 70 % of time (to 2026-12-01), test on the last 30 %.

**Dataset.** 8 distinct sites passed the minimum-records test (sensors with 1 or 9 records are not counted as sites): "Chennai" (provider AirNow, location 8558; only 277 records in the window), Arumbakkam, Velachery, Royapuram, Kodungaiyur, Manali, Manali Village, Perungudi — all `isMonitor: true`. Fresh suitability: **1,263 hours with ≥ 3 sites reporting** (train 881 / test 382), classified *suitable*. 16 API requests for the validation run, 0 retries, 0 failures.

**Estimator versions.** The first run (original estimator, `weightBasis: 'own'`) was biased low. Weights were then based on a common level estimate (`weightBasis: 'common'`, now the default; the original remains selectable). **The Chennai results below are for the current default.** The Chennai holdout is what exposed the bias, so the numbers below are *not* a blind test of the fix; the independent check is the earlier-window comparison further down.

**Results — primary policy (standard), n = 2,746 held-out predictions, calibrated on the first 70 %:**

| | FIELDWISE | Nearest station |
|---|---|---|
| MAE (µg/m³) | 12.80 | 17.64 |
| RMSE | 17.53 | 22.36 |
| Bias (estimate − truth) | −0.14 | −2.00 |
| 95 %-interval coverage | **78.5 %** | n/a |

Decision level (line 60 µg/m³): abstained on 56.3 %; when it decided it agreed with the held-out sensor 98.8 % of the time, **the same as nearest-station on the same cases (98.8 %)**; 12 wrong GO, 2 wrong NO-GO.

**Across QC policies** (calibrated; same split):

| Policy | Retained / input | Excluded | MAE | RMSE | Bias | Coverage | Abstain | Acc. decided | Nearest-station acc. |
|---|---|---|---|---|---|---|---|---|---|
| raw | 8488 / 8488 | 0 | 12.73 | 17.46 | -0.09 | 78.5 % | 55.9 % | 98.9 % | 98.9 % |
| lenient | 8488 / 8488 | 0 | 12.73 | 17.46 | -0.09 | 78.5 % | 55.9 % | 98.9 % | 98.9 % |
| **standard** | 8287 / 8488 | 201 | 12.80 | 17.53 | -0.14 | 78.5 % | 56.3 % | 98.8 % | 98.8 % |
| strict | 6637 / 8488 | 1851 | 11.34 | 16.25 | -0.45 | 85.0 % | 60.0 % | 98.8 % | 98.8 % |
Nearest-station RMSE is 22.25 (raw/lenient), 22.36 (standard) and 18.79 (strict), so FIELDWISE is lower under every policy. **The conclusions do not depend on the QC policy.**

**By distance** (standard): 0–5 km: n = 1,581, MAE 12.4, coverage 76 %; 5–10 km: n = 1,165, MAE 13.3, coverage 82 %; **no held-out pairs beyond 10 km**, so performance at Vellore-like distances (7–16 km, sometimes 25 km) is largely untested. Some station pairs are < 1 km apart, so the short-distance rows are optimistic.

### What this shows honestly
* **Lower value error than nearest-station** (MAE 27 % lower) and essentially **no average bias** with the current estimator.
* **Intervals are still too narrow:** 78.5 % coverage against a nominal 95 %.
* **Abstaining did not make decisions more accurate** than nearest-station on the cases it decided (tie at 98.8 %); it abstained on 56 % of cases, so it is conservative rather than demonstrably more accurate. The abstention benefit is **not demonstrated** by this data.
* Calibration chose the additive-heterogeneity model and parameters at the edge of the search grid (spatial 0.2, temporal 0.3, error scale ×2), so the grid was too narrow. With the uncalibrated defaults: MAE 12.70, bias +0.12, coverage 49.9 %, abstained 36.6 %, 139 wrong GO / 36 wrong NO-GO.

### The low-bias fix and how it was checked
**Cause.** In the original estimator each reading's error budget is proportional to *that reading*, so a reading that happens to be low looks more precise and gets more weight; the combined estimate drifts low. A synthetic check with known truth (3 stations, 10 %, 20 %, 30 % multiplicative noise) gave bias of about −1 %, −5 %, −11 %.

**Fix (one attempt, nothing tuned).** Scale every reading's error budget by one common level (the median of the readings being combined) instead of by its own value, so weights no longer depend on each reading's own noise. Config: `weightBasis: 'common'` (default) or `'own'` (original, kept as fallback). No parameter was fitted for this.

**Independent check** — Chennai, *earlier 70 % of the period* (2026-10-20 → 2026-12-01, not the window that exposed the bias), uncalibrated default parameters, multiplicative heterogeneity, n = 5,846:

| | MAE | RMSE | Bias | Coverage | Acc. decided | Wrong GO | Wrong NO-GO |
|---|---|---|---|---|---|---|---|
| original (`own`) | 14.66 | 25.57 | −7.69 | 46.9 % | 91.7 % | 307 | 57 |
| fixed (`common`) | 13.35 | 23.50 | +0.34 | 56.3 % | 94.6 % | 125 | 105 |

(Nearest-station MAE on the same rows: 17.87.) Bias, MAE and RMSE improved and wrong GO calls fell by 59 %, while wrong NO-GO calls rose (57 → 105): the fix shifts errors from the unsafe side to the cautious side but does not remove them. Under the additive model the gain is small (MAE 12.91 → 13.15; bias −2.91 → +0.24). This is the same city and season, so it shows the fix holds across time within Chennai only. `scripts/compare-estimators.ts` reproduces the comparison.

## 6. Other data sources (checked 2026-12-19)
| Source | Finding |
|---|---|
| [data.gov.in real-time AQI](https://www.data.gov.in/resource/real-time-air-quality-index-various-locations) | Direct fetch returned HTTP 403, so we could not read the page. Search snippets say the resource's API does not exist and offer a "Request API" button; a third-party tutorial claims an API key exists. Licence field not read. **Unverified; not used.** |
| CPCB air-quality portal (airquality.cpcb.gov.in) | JavaScript-rendered; no documented public API or terms found. A manual, day-limited download exists per secondary sources. **Not scraped.** |
| [TNPCB CARE AIR](https://tnpcb.gov.in/careaircenter.php) | Public **PDF graphs**, one per station-year (Vellore: 2021–2023). No CSV/API; only "all rights reserved". **Not used** (not machine-readable, rights unclear, older than the data we have). |
| Sensor.Community | API returned **0 sensors within 150 km** of Vellore. |
| AirGradient (via OpenAQ) | Nearest sensors are in Bengaluru (~158 km). |
| Open-Meteo CAMS air quality | Model output, not observations — would break "real measured" labelling. **Not used.** |

All official sources are the same CPCB/TNPCB network that OpenAQ mirrors, so none can add monitoring stations near Vellore.

## 7. Regional context
Stations are tiered by distance from the ground: **local** ≤ 25 km (the only tier ever passed to the decision engine), **regional** ≤ 100 km, **distant** ≤ 200 km. Regional and distant stations are displayed with their measurement times for context and are never treated as readings at the ground (tested: even fresh, they produce no evidence, and the engine independently drops them as too far). For the Vellore placeholder, the nearest live station is 26.9 km away (regional), then Tirupati at 77–81 km; Chennai stations are 115–117 km away.

## 8. Data provenance and labelling
| State | Meaning | Where |
|---|---|---|
| `measured` / **LIVE** | A local station's *measurement time* is within 3 h of now. Retrieval time is never used. | Vellore Live, Chennai Live demo |
| `replay` / **HISTORICAL** | Real historical observations replayed with true timestamps and gaps | Vellore 2025 Replay; Chennai validation data |
| **VALIDATED** | Results of the real leave-one-station-out backtest, labelled "Chennai, not Vellore" | Chennai tab |
| `simulated` / **SIMULATED** | Synthetic scenarios, and any reading edited in the stress lab (relabelled on edit) | Simulated Stress Lab, what-if edits |

"LIVE" is claimed only when `liveStatus` finds a local observation younger than 3 hours at view time; otherwise the badge says STALE or NO DATA and the Chennai live demo is disabled.

## 9. Claims we cannot make
* That FIELDWISE is validated in **Vellore** (2 sites; no validation exists).
* That the ground coordinates are the cricket ground (placeholders, `coordsVerified: false`).
* That Vellore has live monitoring (nothing local has reported for over a year).
* That abstention improves decision accuracy (not shown in Chennai).
* That the intervals are 95 % intervals (78.5 % coverage measured in Chennai).
* That the estimate is unbiased in general (≈ 0 bias in Chennai after the common-level weighting fix; untested elsewhere and at 10–25 km).
* That results hold at 10–25 km distances, in other seasons, or at other PM2.5 levels (untested).
* That agreement with a held-out sensor says anything about health outcomes, or that GO means "safe".
* Any licence for redistributing the data (OpenAQ gives none in metadata).
