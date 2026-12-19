# OpenAQ discovery report

Generated 2026-12-19T19:23:32.358Z · 31 API request(s) · all numbers below come from OpenAQ API responses (no synthetic data).

## Verdict

**Real-data backtest suitability: SUITABLE** (window `recent`: 2026-10-20 → 2026-12-19)

- 8 distinct sites, 1263 aligned hours over 59.8 days; train 881 / test 382.
- 2 sensor(s) have fewer than 48 usable hourly records and are not counted as sites.

## Station summary (PM2.5 sensors)

| Station | Distance (nearest ground) | Sensor type | Latest PM2.5 | Last reported (UTC / IST) | Data status |
|---|---|---|---|---|---|
| US Diplomatic Post: Chennai (id 2461) | 0.87 km (CHN) | reference | 73.4 µg/m³ | 2016-11-09 16:30 UTC / 2016-11-09 22:00 IST (10.1 y ago) | dormant |
| Ant Gradient (id 6552399) | 3.57 km (CHN) | low-cost | 116.5 µg/m³ | 2026-12-08 15:00 UTC / 2026-12-08 20:30 IST (11.2 d ago) | last-30d |
| Arumbakkam, Chennai - TNPCB (id 11581) | 4.26 km (CHN) | reference | 76.0 µg/m³ | 2026-12-19 18:00 UTC / 2026-12-19 23:30 IST (1.4 h ago) | live |
| Chennai (id 8558) | 4.37 km (CHN) | reference | 43.0 µg/m³ | 2026-12-05 19:30 UTC / 2026-12-06 01:00 IST (14.0 d ago) | last-30d |
| Velachery Res. Area, Chennai - CPCB (id 5655) | 6.19 km (CHN) | reference | 37.8 µg/m³ | 2026-12-19 18:00 UTC / 2026-12-19 23:30 IST (1.4 h ago) | live |
| Royapuram, Chennai - TNPCB (id 11578) | 6.57 km (CHN) | reference | 48.0 µg/m³ | 2026-12-19 18:00 UTC / 2026-12-19 23:30 IST (1.4 h ago) | live |
| IIT (id 2549) | 7.63 km (CHN) | reference | 70.0 µg/m³ | 2018-02-22 03:45 UTC / 2018-02-22 09:15 IST (8.8 y ago) | dormant |
| Kodungaiyur, Chennai - TNPCB (id 11579) | 7.69 km (CHN) | reference | 72.0 µg/m³ | 2026-12-19 18:00 UTC / 2026-12-19 23:30 IST (1.4 h ago) | live |
| Chennai (id 6552300) | 7.82 km (CHN) | low-cost | 57.5 µg/m³ | 2026-12-05 07:00 UTC / 2026-12-05 12:30 IST (14.5 d ago) | last-30d |
| Alandur Bus Depot (id 378) | 9.44 km (CHN) | reference | 111.7 µg/m³ | 2018-02-22 03:45 UTC / 2018-02-22 09:15 IST (8.8 y ago) | dormant |
| Manali, Chennai - CPCB (id 2586) | 11.71 km (CHN) | reference | 34.3 µg/m³ | 2026-12-19 18:00 UTC / 2026-12-19 23:30 IST (1.4 h ago) | live |
| Manali Village, Chennai - TNPCB (id 10780) | 11.84 km (CHN) | reference | 48.0 µg/m³ | 2026-12-19 18:00 UTC / 2026-12-19 23:30 IST (1.4 h ago) | live |
| Perungudi, Chennai - TNPCB (id 12046) | 11.97 km (CHN) | reference | 55.8 µg/m³ | 2026-12-19 18:00 UTC / 2026-12-19 23:30 IST (1.4 h ago) | live |
| Alandur Bus Depot, Chennai - CPCB (id 5558) | 22.72 km (CHN) | reference | 88.8 µg/m³ | 2022-10-31 01:45 UTC / 2022-10-31 07:15 IST (4.1 y ago) | dormant |
| Alandur Bus Depot, Chennai - CPCB (id 3409319) | 22.72 km (CHN) | reference | 30.2 µg/m³ | 2025-12-02 11:00 UTC / 2025-12-02 16:30 IST (1.0 y ago) | dormant |

★ = explicitly inspected location. Sensor type is taken from OpenAQ's `isMonitor` metadata; `unknown` means OpenAQ does not say.

## Coverage analysis

- Monitoring locations discovered: **15** (0 have no PM2.5 sensor)
- PM2.5 sensors: **15** — reference (metadata-confirmed): **13**, low-cost/non-reference (metadata-confirmed): **2**, class unknown: **0**
- Reporting within 3 h: **7** · within 24 h: **7** · within 7 d: **7** · within 30 d: **10**
- Stale (last data older than 24 h): **8** · no usable readings: **0** · eligible for validation: **8**

### Chennai demo ground (city-centre placeholder) (CHN)

| Radius | Locations | PM2.5 sensors |
|---|---|---|
| 1km | 1 | 1 |
| 5km | 4 | 4 |
| 10km | 10 | 10 |
| 25km | 15 | 15 |

Nearest PM2.5 sensor: US Diplomatic Post: Chennai at 0.87 km · nearest reporting within 24 h: Arumbakkam, Chennai - TNPCB at 4.26 km

## Historical availability

### Window `recent`: 2026-10-20 → 2026-12-19 — suitable

| Sensor | Sensor date range | Records | Hourly completeness | Median gap | Gaps >3 h (longest) | Dups dropped / conflicting | QC retained / flagged / excluded | Native cadence | Notes |
|---|---|---|---|---|---|---|---|---|---|
| US Diplomatic Post: Chennai (openaq:2461) | 2016-01-30 → 2016-11-09 | 0 | — | — | 0 (0.0 h) | 0 / 0 | — | — | sensor has no data in this window (by its first/last dates) |
| Chennai (openaq:8558) | 2022-10-03 → 2026-12-05 | 277 | 19% | 60 min | 7 (137.0 h) | 0 / 0 | 277 / 0 / 0 | — |  |
| Arumbakkam, Chennai - TNPCB (openaq:11581) | 2020-11-08 → 2026-12-19 | 1255 | 87% | 60 min | 9 (84.0 h) | 0 / 0 | 1240 / 0 / 15 | 15.0 min |  |
| Ant Gradient (openaq:6552399) | 2026-12-08 → 2026-12-08 | 1 | 0% | — | 0 (0.0 h) | 0 / 0 | 1 / 0 / 0 | — | only 1 usable hourly record(s) (< 48) — not used as a site |
| Alandur Bus Depot (openaq:378) | 2017-02-18 → 2018-02-22 | 0 | — | — | 0 (0.0 h) | 0 / 0 | — | — | sensor has no data in this window (by its first/last dates) |
| IIT (openaq:2549) | 2017-02-18 → 2018-02-22 | 0 | — | — | 0 (0.0 h) | 0 / 0 | — | — | sensor has no data in this window (by its first/last dates) |
| Velachery Res. Area, Chennai - CPCB (openaq:5655) | 2018-03-09 → 2026-12-19 | 938 | 65% | 60 min | 17 (183.0 h) | 0 / 0 | 927 / 560 / 11 | 15.0 min |  |
| Royapuram, Chennai - TNPCB (openaq:11578) | 2020-11-08 → 2026-12-19 | 1209 | 84% | 60 min | 14 (84.0 h) | 0 / 0 | 1171 / 0 / 38 | 15.0 min |  |
| Kodungaiyur, Chennai - TNPCB (openaq:11579) | 2020-11-08 → 2026-12-19 | 1262 | 88% | 60 min | 8 (84.0 h) | 0 / 0 | 1240 / 0 / 22 | 15.0 min |  |
| Chennai (openaq:6552300) | 2026-11-29 → 2026-12-05 | 9 | 1% | 540 min | 4 (70.0 h) | 0 / 0 | 9 / 0 / 0 | — | only 9 usable hourly record(s) (< 48) — not used as a site |
| Manali, Chennai - CPCB (openaq:2586) | 2017-02-18 → 2026-12-19 | 1110 | 77% | 60 min | 17 (84.0 h) | 0 / 0 | 1079 / 7 / 31 | 15.0 min |  |
| Alandur Bus Depot, Chennai - CPCB (openaq:5558) | 2018-03-09 → 2022-10-31 | 0 | — | — | 0 (0.0 h) | 0 / 0 | — | — | sensor has no data in this window (by its first/last dates) |
| Manali Village, Chennai - TNPCB (openaq:10780) | 2019-07-19 → 2026-12-19 | 1223 | 85% | 60 min | 12 (84.0 h) | 0 / 0 | 1192 / 4 / 31 | 15.0 min |  |
| Perungudi, Chennai - TNPCB (openaq:12046) | 2025-02-18 → 2026-12-19 | 1214 | 84% | 60 min | 12 (84.0 h) | 0 / 0 | 1161 / 57 / 53 | 15.0 min |  |
| Alandur Bus Depot, Chennai - CPCB (openaq:3409319) | 2025-02-18 → 2025-12-02 | 0 | — | — | 0 (0.0 h) | 0 / 0 | — | — | sensor has no data in this window (by its first/last dates) |

Distinct sites with data: **8** · hours with ≥3 sites reporting: **1263** · ≥2 sites: 1265 · aligned span 59.8 d · train/test aligned hours: 881/382

Overlap between stations (hours both reported):

| A | B | Overlap hours | Median \|A−B\| µg/m³ | Conflicting hours |
|---|---|---|---|---|
| openaq:11581 | openaq:11579 | 1226 | 8.9 | 39 |
| openaq:11581 | openaq:10780 | 1175 | 10.7 | 38 |
| openaq:11579 | openaq:10780 | 1172 | 10.9 | 68 |
| openaq:11581 | openaq:11578 | 1147 | 8.0 | 49 |
| openaq:11578 | openaq:11579 | 1147 | 9.9 | 63 |
| openaq:11579 | openaq:12046 | 1143 | 10.7 | 80 |
| openaq:11581 | openaq:12046 | 1140 | 7.7 | 58 |
| openaq:11578 | openaq:10780 | 1100 | 8.0 | 32 |
| openaq:10780 | openaq:12046 | 1098 | 7.9 | 45 |
| openaq:11578 | openaq:12046 | 1076 | 4.6 | 16 |
| openaq:11581 | openaq:2586 | 1068 | 16.5 | 239 |
| openaq:11579 | openaq:2586 | 1063 | 15.5 | 238 |
| openaq:2586 | openaq:10780 | 1021 | 12.7 | 189 |
| openaq:2586 | openaq:12046 | 1004 | 11.5 | 147 |
| openaq:11578 | openaq:2586 | 999 | 11.1 | 145 |

## Method notes

- Locations: `GET /v3/locations?coordinates=lat,lon&radius=…` at 1, 5, 10 and 25 km (25 km is the API maximum) for every ground; results merged and de-duplicated.
- Latest value: `GET /v3/locations/{id}/latest`; the timestamp shown is the original measurement time from the API, never the retrieval time. A missing or invalid latest value is reported as such, not as zero.
- History: `GET /v3/sensors/{id}/hours` (hourly aggregates, paginated); observation time = end of the averaging hour. Native cadence is estimated from a one-day raw sample.
- Sensor type comes from OpenAQ metadata only (`isMonitor`). Nothing is inferred from appearance or name.
- Site clustering: sensors within 0.5 km count as one site, so co-located twins do not inflate the evidence.
