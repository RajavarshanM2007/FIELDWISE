<div align="center">

# 🌫️ FIELDWISE · Clear Air Window

**Don't just trust the air-quality number. Trust the evidence behind it.**

A decision-robustness engine for outdoor practice planning — built for **WeMakeDevs × AWS Winter Hacks 2026**.

![status](https://img.shields.io/badge/status-hackathon%20prototype-orange) ![stack](https://img.shields.io/badge/React%20%2B%20TypeScript-AWS%20Serverless-0f766e) ![data](https://img.shields.io/badge/data-live%20%7C%20historical%20%7C%20validated%20%7C%20simulated-38bdf8)


<img src="docs/screenshot.png" alt="FIELDWISE home screen" width="820">

</div>

## The problem
In winter smog a captain must decide *when and where* the team can practise outdoors. Air-quality apps show a number. But the number may come from a station 8 km away, reported hours ago, or from nearby sensors that disagree. **The real question isn't "what is the AQI?" — it's "is the evidence good enough to act on?"**

## The idea
FIELDWISE treats a recommendation as something that must survive scrutiny. For each ground it answers:

| | |
|---|---|
| 🟢🔴🟡 **What does the evidence support?** | `GO`, `NO-GO`, or **`ABSTAIN`** — abstaining is a first-class answer |
| 🧪 **How fragile is that?** | how much the evidence could be wrong before the answer changes |
| 🔀 **What would reverse it?** | the smallest change to a reading, a sensor failure, or simply time passing |
| 🔎 **What would help most?** | the single extra measurement most likely to settle an uncertain case |
| 🏷️ **Where did each number come from?** | every reading is labelled live, historical or simulated |

## Four modes — never mixed
| Mode | Data | Badge |
|---|---|---|
| **Vellore Campus — Live Evidence** | Latest real observations from stations within 25 km. Right now none has reported for over a year, so it **abstains and explains why**. Regional stations are shown for context and never used as local readings. | `LIVE` only if a local measurement is < 3 h old, otherwise `STALE` / `NO DATA` |
| **Vellore 2025 — Historical Replay** | Real Feb–Dec 2025 hourly records from the two Vellore-area monitors, replayed with true timestamps, gaps and outages. Scrub through time and watch decisions change. | `HISTORICAL` |
| **Chennai — External Validation / Live Demo** | Chennai has a dense monitoring network, so it is used for a real-data leave-one-station-out validation and (when fresh data exist) a live multi-station demo. **This is Chennai, not Vellore.** | `VALIDATED` / `LIVE` |
| **Simulated Stress Lab** | Synthetic scenarios (stale, distant, conflicting evidence) and what-if edits. | `SIMULATED` |

## Key capabilities (implemented)
- Evidence engine: distance, age, sensor type, data validity and station disagreement, with explainable exclusions
- Three-way decision with abstention; flip analysis; sensor-failure and "decision shelf life"; value-of-information ranking
- Interactive stress lab and historical time-travel
- OpenAQ data pipeline: station discovery, chunked/retried history download, explicit quality-control policies, duplicate-station handling
- Time-aligned leave-one-station-out backtest with temporal holdout
- Serverless AWS backend and infrastructure-as-code (synthesizes; **not yet deployed**)

## Honest status
- **Vellore has two physical monitoring sites** (OpenAQ lists three records; two are the same station), and neither is currently reporting. FIELDWISE is therefore **not validated in Vellore**, and the ground coordinates in `infra/grounds.json` are **placeholders**, not verified cricket-ground locations.
- **Chennai validation (real data):** lower value error than "nearest station" (MAE 12.8 vs 17.6 µg/m³) and ~zero bias after a common-level weighting fix (the original estimator was biased −7.5 µg/m³; the fix was checked on an earlier window than the one that exposed it). The nominal 95 % interval still covered the held-out reading only ~78 % of the time, and abstaining did **not** make decisions more accurate than nearest-station on the cases it decided. Details: [docs/DATA_FINDINGS.md](docs/DATA_FINDINGS.md).
- The estimator's parameters are not tuned for Vellore. The AWS stack has not been deployed yet.

## Architecture (high level)
```mermaid
flowchart LR
  EB[Amazon EventBridge<br/>schedule] --> ING[AWS Lambda<br/>ingest]
  ING -->|latest readings| DDB[(Amazon DynamoDB)]
  OAQ[(OpenAQ API)] --> ING
  DDB --> API[AWS Lambda<br/>decision API]
  API --> GW[Amazon API Gateway]
  GW --> WEB[React app on AWS Amplify]
  WEB -. same engine runs in the browser<br/>for instant what-if .-> WEB
```

## Tech stack
React · TypeScript · Tailwind CSS · AWS Lambda (Node.js) · Amazon DynamoDB · Amazon EventBridge · Amazon API Gateway (HTTP API) · AWS Amplify Hosting · Amazon CloudWatch · AWS CDK · Vitest

## Run it locally
```bash
npm install
npm test                 # engine + backend tests
npm run dev              # web app on http://localhost:5173
```
The **Simulated Stress Lab** works immediately. The other modes use datasets built from real OpenAQ data; a free [OpenAQ](https://explore.openaq.org) API key in the `OPENAQ_API_KEY` environment variable is needed to (re)build them (the repo ships the files from the last run in `web/public/`):
```bash
npm run spike            # discover stations around each ground in infra/grounds.json → data/openaq-discovery-report.md
npm run data             # build all three datasets below
npm run data:replay      #   Vellore 2025 replay
npm run data:chennai     #   Chennai validation (writes web/public/validation-chennai.json)
npm run data:live        #   live snapshot (local / regional / distant stations)
```
Edit `infra/grounds.json` to set your real ground coordinates. Deployment (AWS CDK + Amplify) is described in [docs/SUBMISSION.md](docs/SUBMISSION.md); technical detail in [docs/TECHNICAL.md](docs/TECHNICAL.md); data findings and limitations in [docs/DATA_FINDINGS.md](docs/DATA_FINDINGS.md).

## Full local demo (no AWS needed)
```bash
npm run demo     # local API (emulating API Gateway + Lambda + DynamoDB + EventBridge) + web app
```
See [docs/LOCAL_DEMO.md](docs/LOCAL_DEMO.md). This is local emulation, **not** an AWS deployment. The AWS deployment (EventBridge, Lambda, DynamoDB, Amplify) is fully prepared and tested locally but **not yet deployed**: see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), including its cost section.

## ⚠️ Disclaimer
FIELDWISE compares an *estimated* PM2.5 value with a threshold you choose. **It is not medical advice and does not determine whether conditions are safe.** Its uncertainty ranges are model-based and are only as trustworthy as the validation behind them. Simulated data are clearly labelled and are not real measurements.

## Future possibilities
Widen the calibration grid and fix interval under-coverage · forecast-aware windows · mobile alerts via Amazon SNS · portable-sensor check-ins feeding the value-of-information loop · other decisions with sparse, uneven evidence (field spraying, outdoor events)

## Credits
Data: [OpenAQ](https://openaq.org) and its data providers (CPCB, TNPCB and others). Typefaces Fraunces and Inter (SIL OFL, bundled locally via Fontsource). Built with the assistance of **Claude Code** (Anthropic) for code generation and review; design decisions, testing and verification by the team.
