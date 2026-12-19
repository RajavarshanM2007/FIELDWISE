# OpenAQ discovery report

Generated 2026-12-19T18:30:57.546Z · 4 API request(s) · all numbers below come from OpenAQ API responses (no synthetic data).

## Verdict

**Real-data backtest suitability: INSUFFICIENT** (window `recent`: 2026-11-19 → 2026-12-19)

- Only 0 geographically distinct site(s) have data; at least 3 are needed so each held-out site has 2 neighbours.

Validation: Not run: real data is insufficient for a leave-one-station-out backtest. No validation results exist.

## Station summary (PM2.5 sensors)

| Station | Distance (nearest ground) | Sensor type | Latest PM2.5 | Last reported (UTC / IST) | Data status |
|---|---|---|---|---|---|
| Vasanthapuram, Vellore - TNPCB ★ (id 358451) | 7.13 km (VLR) | reference | 62.0 µg/m³ | 2022-10-31 01:45 UTC / 2022-10-31 07:15 IST (4.1 y ago) | dormant |
| Vasanthapuram, Vellore - TNPCB (id 3409349) | 7.13 km (VLR) | reference | 78.0 µg/m³ | 2025-12-09 06:30 UTC / 2025-12-09 12:00 IST (1.0 y ago) | dormant |
| VOC Nagar_SIPCOT, Ranipet - TNPCB (id 3409351) | 16.15 km (VLR) | reference | 47.0 µg/m³ | 2025-10-31 04:45 UTC / 2025-10-31 10:15 IST (1.1 y ago) | dormant |

★ = explicitly inspected location. Sensor type is taken from OpenAQ's `isMonitor` metadata; `unknown` means OpenAQ does not say.

## Coverage analysis

- Monitoring locations discovered: **3** (0 have no PM2.5 sensor)
- PM2.5 sensors: **3** — reference (metadata-confirmed): **3**, low-cost/non-reference (metadata-confirmed): **0**, class unknown: **0**
- Reporting within 3 h: **0** · within 24 h: **0** · within 7 d: **0** · within 30 d: **0**
- Stale (last data older than 24 h): **3** · no usable readings: **0** · eligible for validation: **0**

### Vellore campus ground (placeholder coordinates) (VLR)

| Radius | Locations | PM2.5 sensors |
|---|---|---|
| 1km | 0 | 0 |
| 5km | 0 | 0 |
| 10km | 2 | 2 |
| 25km | 3 | 3 |

Nearest PM2.5 sensor: Vasanthapuram, Vellore - TNPCB at 7.13 km · nearest reporting within 24 h: **none**

## Historical availability

### Window `recent`: 2026-11-19 → 2026-12-19 — insufficient

| Sensor | Sensor date range | Records | Hourly completeness | Median gap | Gaps >3 h (longest) | Dups dropped / conflicting | QC retained / flagged / excluded | Native cadence | Notes |
|---|---|---|---|---|---|---|---|---|---|
| Vasanthapuram, Vellore - TNPCB (openaq:358451) | 2022-09-13 → 2022-10-31 | 0 | — | — | 0 (0.0 h) | 0 / 0 | — | — | sensor has no data in this window (by its first/last dates) |
| Vasanthapuram, Vellore - TNPCB (openaq:3409349) | 2025-02-18 → 2025-12-09 | 0 | — | — | 0 (0.0 h) | 0 / 0 | — | — | sensor has no data in this window (by its first/last dates) |
| VOC Nagar_SIPCOT, Ranipet - TNPCB (openaq:3409351) | 2025-02-18 → 2025-10-31 | 0 | — | — | 0 (0.0 h) | 0 / 0 | — | — | sensor has no data in this window (by its first/last dates) |

Distinct sites with data: **0** · hours with ≥3 sites reporting: **0** · ≥2 sites: 0 · aligned span 0.0 d · train/test aligned hours: 0/0

## Method notes

- Locations: `GET /v3/locations?coordinates=lat,lon&radius=…` at 1, 5, 10 and 25 km (25 km is the API maximum) for every ground; results merged and de-duplicated.
- Latest value: `GET /v3/locations/{id}/latest`; the timestamp shown is the original measurement time from the API, never the retrieval time. A missing or invalid latest value is reported as such, not as zero.
- History: `GET /v3/sensors/{id}/hours` (hourly aggregates, paginated); observation time = end of the averaging hour. Native cadence is estimated from a one-day raw sample.
- Sensor type comes from OpenAQ metadata only (`isMonitor`). Nothing is inferred from appearance or name.
- Site clustering: sensors within 0.5 km count as one site, so co-located twins do not inflate the evidence.
