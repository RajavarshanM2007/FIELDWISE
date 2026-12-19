# Submission kit

> **Verify the rules yourself.** I could not find an official page for a 17–20 Dec 2026 "Winter Hacks" event. The WeMakeDevs × AWS rules page I did find lists: a **public GitHub repo**, a **demo video up to 3 minutes**, a **short write-up (problem, how you built it, where AWS fits)**, a WeMakeDevs account, and an AWS Builder Center profile (university verification). Re-read the rules for *your* event and adjust.

## Checklist
- [ ] Deploy the stack and confirm the AWS-backed live path works (steps below) — the video must show real AWS, so this is the critical path
- [ ] Refresh the live snapshot right before recording: `npm run data:live` (the Chennai live demo only enables itself when a local observation is < 3 h old)
- [ ] Put your real cricket-ground coordinates in `infra/grounds.json` (they are placeholders now) and set `coordsVerified` to `true` only if they are verified
- [ ] Screenshot → `docs/screenshot.png`
- [ ] Push public repo (`git status`: `.env`, `data/history.json` and `data/cache/` are git-ignored; the datasets in `web/public/` are real OpenAQ data — check licence/attribution wording)
- [ ] Record ≤ 3 min video, upload to YouTube
- [ ] Publish write-up (text below) where the rules require (likely AWS Builder Center)
- [ ] Acknowledge AI tools (text below)

## Deploy (≈ 20 min once credentials work) — not yet run from the authoring environment
```bash
aws login                                   # or: aws configure
aws ssm put-parameter --name /fieldwise/openaq-api-key --type SecureString --value "<your OpenAQ key>"
cd infra && npx cdk bootstrap && npx cdk deploy      # note the ApiUrl output; grounds VLR and CHN are ingested every 30 min
aws lambda invoke --function-name <IngestFunctionName output> out.json && cat out.json   # seed data now
curl <ApiUrl>/grounds                                 # should list VLR and CHN
cd .. && API_URL=<ApiUrl> ./scripts/deploy-web.sh     # Amplify Hosting
```
Then set `VITE_API_URL=<ApiUrl>` (the deploy script does this for the Amplify build); the Live tabs then show an **AWS API (DynamoDB)** source toggle. Check CloudWatch logs of the ingest function: the per-ground summary shows stations found / stored / errors. **If it errors, fix it before recording** — the OpenAQ client has been run against the real API for discovery, history and latest readings, but the Lambda/DynamoDB path has not been deployed yet.

## What data you can honestly show
| Mode | Data | What you may say |
|---|---|---|
| Vellore Campus — Live Evidence | Real; nothing local has reported for > 1 year | "Right now FIELDWISE abstains here because no local station has fresh data — it will not guess." |
| Vellore 2025 — Historical Replay | Real Feb–Dec 2025 (2 sites) | "Real recorded data replayed with its real gaps. Two sites are not enough to validate, so we do not claim validation for Vellore." |
| Chennai — External Validation | Real, 8 sites, 60 days | The measured numbers **as they are**, including the bias and under-coverage (see `docs/DATA_FINDINGS.md`). Always say "Chennai". |
| Chennai — Live demo | Real, only when fresh | "Live multi-station operation in a dense network, clearly a different city." Enabled only if a measurement is < 3 h old. |
| Simulated Stress Lab | Synthetic | "Stress tests — not real data." |

## Write-up (≈ 250 words, edit with real facts)
**FIELDWISE — Clear Air Window.** During winter smog a campus captain has to decide when and where to practise outdoors. Air-quality apps show a number, but the number may come from a distant station, hours old, or from nearby sensors that disagree. FIELDWISE asks a different question: *is the evidence good enough to act on?*

For each ground it returns GO, NO-GO or ABSTAIN, shows how fragile that call is, finds the smallest change in the evidence (a reading, a failed sensor, or just time passing) that would reverse it, and ranks which single extra measurement would most help settle an uncertain case. Every reading is labelled live, historical or simulated, and regional stations are never used as local readings.

**Built on AWS:** EventBridge triggers a Lambda that ingests the latest PM2.5 readings into DynamoDB; an API Gateway + Lambda API serves the decision engine; the React front end is hosted on Amplify; CloudWatch monitors ingestion. The same TypeScript engine runs in Lambda (source of truth, audit trail) and in the browser (instant what-if).

**Honest status:** the engine, data pipeline and backend are tested (132 tests). Vellore has only two physical monitoring sites and none is currently reporting, so FIELDWISE abstains there live and we claim no Vellore validation; a real-data validation on Chennai's dense network shows lower value error than nearest-station (MAE 12.8 vs 17.6), a low bias that we diagnosed and fixed (checked on an earlier time window), but intervals that are still too narrow (78 % coverage vs 95 % nominal) and no demonstrated accuracy gain from abstention — all documented in the repository. It compares estimated PM2.5 with a user-chosen line and is not medical advice.

## AI-tool acknowledgement (paste into submission)
"This project was built with substantial assistance from Claude Code (Anthropic, model Claude Sonnet 5.5) for code generation, test writing and documentation. We selected the concept, reviewed and tested the code, and are responsible for it. Where results (e.g. validation) are reported they come from running the included scripts on the data described."

## Demo script (≤ 3:00) — rehearse until it takes 2:40
| Time | Show | Say |
|---|---|---|
| 0:00 | **Vellore Campus — Live Evidence** (ABSTAIN, "No local station has a valid, fresh observation") | "This is our real campus location. The nearest monitors last reported over a year ago, so FIELDWISE refuses to guess — and tells us exactly why." |
| 0:20 | Scroll to **Regional context** | "Fresh stations exist 27 km and 115 km away, but they are not our field. They are shown for context and never used as local readings." |
| 0:35 | **Vellore 2025 — Historical Replay**: press ▶, then "next change" | "Real 2025 data with its real outages. Watch the decision move between GO and ABSTAIN as stations drop out." |
| 1:00 | Pick a GO moment → drag a reading across the amber tick | "The amber mark is the exact point this reading flips the decision — computed, not guessed." |
| 1:20 | **Simulated Stress Lab** → Ground C | "Stress test: three fresh nearby stations that disagree. It widens the range instead of averaging the conflict away. Every edited reading is relabelled SIMULATED." |
| 1:45 | Value of information panel | "And it tells us what to check next. Model-relative, not a safety probability." |
| 2:00 | **Chennai → External validation** | State the real numbers: lower MAE than nearest-station, ≈ zero bias after our fix, **78 % coverage vs 95 % nominal**, abstaining did **not** improve accuracy. "We report this honestly — including the bias we found and fixed." |
| 2:25 | **Chennai → Live demo** (only if enabled) then AWS console: DynamoDB items, CloudWatch ingest log, EventBridge rule | "Live multi-station operation: EventBridge → Lambda → DynamoDB → API Gateway → this app. A different city, clearly labelled." |
| 2:50 | Title card | "Don't just trust the number. Trust the evidence." |

If the Chennai live demo is disabled or the AWS path is not working at recording time, **do not fake it**: say so, show the architecture and tests, and use the replay and validation instead.

## Likely judge questions — honest answers
- *"Is the confidence a probability?"* No. It is a model-based interval; in Chennai its nominal 95 % interval covered 78 %. We never present it as a probability of safety.
- *"Does abstaining actually help?"* Not demonstrated: in Chennai the engine abstained 56 % of the time and, when it decided, was as accurate as nearest-station (98.8 % vs 98.8 %), not better. Its value error was lower (MAE 12.8 vs 17.6). We report that.
- *"Was it biased?"* The original estimator was (−7.5 µg/m³): each reading's error budget grew with the reading, so low readings got more weight. We weighted by a common level instead and checked on a different time window (bias −7.7 → +0.3). Same city and season only.
- *"Is it validated in Vellore?"* No — Vellore has two physical monitoring sites (OpenAQ lists three records; two are the same station) and none is reporting now. Chennai is used as external validation and is labelled as Chennai everywhere.
- *"Isn't this just inverse-distance weighting?"* The weighting is the base layer. The contribution is the decision layer: abstention, flip analysis, value of information, strict real/historical/simulated separation — with tests that verify the reported flip points.
- *"Why abstain with 2 stations?"* One sensor cannot detect its own fault; `minObservations` is configurable.
- *"Why did you change the conflict model?"* Additive pooling penalised a co-located reference sensor like noisy ones; multiplicative overdispersion preserves relative trust. Both exist; the backtest chose additive on Chennai data (with parameters at the grid edge).
