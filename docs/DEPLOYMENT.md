# Deploying FIELDWISE to AWS

> **Status: nothing in this document has been run.** No AWS resource exists. The stack synthesizes, is covered by 23 template tests, and the Lambda bundle and Amplify build were verified locally. A real deployment has **not** been attempted, so expect to debug at least one thing on first deploy.
>
> **Cost: read §3 before running anything.** AWS credits do not guarantee ₹0, and the prices below are from my knowledge of AWS's public pricing and are **not verified for your account or region**. Check them against the AWS pricing pages and your Billing console first.

## 1. Architecture

```
                       every 30 min (rate)                       reads the key at run time
 Amazon EventBridge ───────────────────▶ AWS Lambda "ingest" ──────────────▶ SSM Parameter Store
   (rule, 1 retry)                           │  │                              /fieldwise/openaq-api-key
                                             │  └───────────────▶ OpenAQ v3 API (latest PM2.5 per station)
                       writes only what changed │
                                             ▼
                                    Amazon DynamoDB  (PK/SK, TTL 14 d obs / 30 d decisions)
                                             ▲  read-only
 Browser ──▶ AWS Amplify Hosting             │
   (React/Vite, built from GitHub main)      │
        │  GET /grounds/{id}/evidence        │
        └──────────▶ API Gateway (HTTP API, GET only, 10 rps) ──▶ AWS Lambda "api" (same engine package)
                                                                      │
 CloudWatch: Lambda logs (7 days, JSON lines) + alarm on ingest errors┘
```

The decision engine runs in two places on purpose: the API Lambda (source of truth, uses DynamoDB) and the browser (instant what-if editing, replay, simulation). Replay, Chennai validation and the simulated lab need no backend; they are static files in the app.

## 2. Status of the four required services

| Service | Defined in code | Tested locally | Deployed |
|---|---|---|---|
| **EventBridge** (30-min rule → ingest Lambda, 1 retry) | `infra/lib/stack.ts` | template asserted: schedule, target is the *ingest* function, invoke permission | **No** |
| **Lambda** (`api`, `ingestHandler`) | `backend/src/handlers.ts` | handler logic: 93 backend tests; the *bundled* artifact loads and serves `/health` | **No** |
| **DynamoDB** (provisioned 10 RCU / 5 WCU, TTL) | `infra/lib/stack.ts`, `backend/src/store.ts` | store logic with fakes, incl. throttled-batch retry and TTL; **never run against real DynamoDB** | **No** |
| **Amplify Hosting** (GitHub `main`) | `amplify.yml` | the exact install and build commands pass in a clean copy; output contains no secret | **No** (created in the console, §5) |

Also used: API Gateway HTTP API, CloudWatch (logs + 1 alarm), IAM roles (generated), SSM Parameter Store.

### What is local vs. needs AWS
* **Local, working today:** engine, all four UI modes, `npm run demo` (a Node server running the same handler code with an in-memory store; the UI labels it "Local API (emulation, not AWS)").
* **Needs a real deployment to prove:** IAM permissions actually sufficing, the Lambda runtime, DynamoDB behaviour and throttling, API Gateway CORS/throttling, EventBridge firing, OpenAQ reachable from Lambda, Amplify GitHub build.

## 3. Cost and billing risk (every resource)

Region assumed: **ap-south-1 (Mumbai)**. Prices change; "free tier" rules differ between older accounts and accounts on the newer Free plan. **Your Free plan status reports `NOT_STARTED`, so I cannot tell which model applies.** Treat every "free" below as *unconfirmed*.

| Resource | Expected usage | Free-tier cover (unverified) | Credit cover | Realistic exposure | Worst case / what could trigger a charge |
|---|---|---|---|---|---|
| **Lambda** (2 fns, 256 MB) | ~1,440 ingest runs/month (≈15 s) + demo API calls | 1M requests + 400k GB-s per month, historically *always free* | normally eligible | far below the free allowance | a runaway client or a retry storm; bounded by API throttling |
| **EventBridge rule** | 1 schedule, 1,440 invocations/month | scheduled-rule invocations believed free | n/a | ≈ ₹0 | changing it to custom events or Scheduler pricing |
| **DynamoDB** provisioned 10 RCU / 5 WCU | small tables, TTL on | 25 RCU + 25 WCU + 25 GB "always free" *if it applies to your account* | normally eligible | ≈ ₹0 if the free allowance applies | if it does **not**: about US$3 per month fixed (the hard ceiling of provisioned billing); throttled instead of billed beyond it |
| **API Gateway HTTP API** | demo traffic | 1M requests/month for 12 months on *older* accounts only | normally eligible | cents | ≈ US$1 per million requests after any free allowance; throttled to 10 rps, burst 20, which caps sustained spend |
| **CloudWatch** | JSON logs (7-day retention), 1 alarm | 5 GB logs, 10 alarms free | normally eligible | ≈ ₹0 | verbose logging or long retention (neither is configured) |
| **SSM Parameter Store** | 1 standard SecureString (AWS-managed key) | standard parameters free | n/a | ₹0 | choosing the "advanced" tier or a customer-managed KMS key (not used) |
| **Amplify Hosting** | ~3-min build, ~10 MB site | 1,000 build-min, 5 GB stored, 15 GB served per month for 12 months on *older* accounts | check; hosting is usually eligible | cents | about US$0.01 per build minute, US$0.15 per GB served after any allowance. **Every push to `main` triggers a build** unless you turn auto-build off |
| **CDK bootstrap** (S3 bucket, ECR repo, IAM roles) | Lambda zips only (< 1 MB) | S3 5 GB free on older accounts | n/a | cents | **persists after `cdk destroy`**; delete it yourself (§8) |
| Data transfer out, KMS, NAT, EC2, RDS, WAF, Secrets Manager, CloudFront, SNS | **not used** (asserted absent by `infra/test/stack.test.ts`) | | | | |

Things this repository does **not** do for you:
* Budgets and billing alerts **do not stop charges**, only notify. Create a budget anyway, but do not rely on it.
* Credits eligibility is per service and has expiry dates: check *Billing → Credits* for the list and dates before deploying.
* If your account is on the newer **Free plan**, some services may be restricted and the account can be closed when credits or the plan period end unless you upgrade. **This guide never upgrades the plan.** Read the plan terms in the console.
* I cannot see your account. If you cannot confirm coverage for a line above, do not deploy that line.

Cost-limiting choices already in the code: provisioned (not on-demand) DynamoDB, 256 MB functions, 10 rps API throttle, de-duplicated writes (an unchanged reading is not rewritten; an unchanged decision is re-snapshotted at most every 6 h), 7-day log retention, GET-only API, no NAT/EC2/RDS/WAF/KMS. Knobs: `-c ingestMinutes=60` halves the schedule; `-c dynamoBilling=on-demand` switches billing mode.

## 4. Prerequisites (you do these)
1. AWS CLI v2 with a working profile. The access key currently in your `default` profile is **rejected** (`InvalidClientTokenId`). Create a fresh credential and store it as a named profile:
   ```powershell
   aws configure --profile fieldwise        # region: ap-south-1, output: json
   aws sts get-caller-identity --profile fieldwise
   aws freetier get-account-plan-state --profile fieldwise
   ```
   Prefer a short-lived login (`aws login --profile fieldwise`) over a long-lived access key where your account allows it. Never paste keys into chat or commit them.
2. An OpenAQ API key in the `OPENAQ_API_KEY` user environment variable (already set on your machine).
3. Node 22+ and `npm install` run at the repo root.

## 5. Deployment order

**Step 0 — gate (stop here unless all are true):** identity works; you have read §3 and accept it; credits cover the services in §3 or you accept the exposure shown.

**Step 1 — store the OpenAQ key (SecureString).** Done once, by you:
```powershell
$k = [Environment]::GetEnvironmentVariable("OPENAQ_API_KEY","User")
aws ssm put-parameter --name /fieldwise/openaq-api-key --type SecureString --value $k --profile fieldwise --region ap-south-1
Remove-Variable k
```

**Step 2 — bootstrap CDK (one time, creates the staging bucket etc.):**
```powershell
cd infra
npx cdk bootstrap aws://<ACCOUNT_ID>/ap-south-1 --profile fieldwise
```

**Step 3 — review, then deploy the backend:**
```powershell
npx cdk diff   --profile fieldwise            # must show only the resources in §1
npx cdk deploy --profile fieldwise            # note the ApiUrl output
```
CORS is localhost-only at this point, which is intentional.

**Step 4 — seed data and check it works:**
```powershell
aws lambda invoke --function-name <IngestFunctionName output> out.json --profile fieldwise ; Get-Content out.json
aws logs tail <IngestLogGroup output> --since 10m --profile fieldwise     # expect one JSON line: msg "ingest_ok"
curl <ApiUrl>/health          # {"ok":true,"runtime":"aws-lambda"}
curl <ApiUrl>/grounds
curl <ApiUrl>/grounds/CHN/evidence
```
Vellore will show no fresh local data (nothing there has reported for over a year): that is correct, and the app abstains. Chennai should show real, fresh readings.

**Step 5 — Amplify Hosting from GitHub (console, once).** Amplify → *Create new app* → GitHub → authorise the Amplify GitHub App for `RajavarshanM2007/FIELDWISE` only → branch `main`. The repo-root `amplify.yml` is detected (it builds `web/`, publishes `web/dist`). Under *Environment variables* add `VITE_API_URL` = the `ApiUrl` output (public, not a secret). **Recommended for cost control:** turn off automatic builds on push and trigger builds yourself. Save and deploy; note the domain `https://main.<appId>.amplifyapp.com`.

**Step 6 — lock CORS to the real site, then redeploy the backend:**
```powershell
cd infra
npx cdk deploy --profile fieldwise -c amplifyOrigin=https://main.<appId>.amplifyapp.com
```

**Step 7 — verify end to end:**
```powershell
curl -i -H "Origin: https://main.<appId>.amplifyapp.com" <ApiUrl>/health   # access-control-allow-origin present
curl -i -H "Origin: https://evil.example"                <ApiUrl>/health   # no allow-origin header
```
Open the Amplify URL → *Chennai → Live demo* → the source switch should read **AWS Lambda + DynamoDB**, not "Local API (emulation, not AWS)". If it says the API is unreachable the app falls back to the bundled snapshot and says so.

## 6. Security summary
* OpenAQ key: SSM SecureString only; Lambda env holds the parameter *name*; never logged, never in DynamoDB, never in the frontend or this repo (test-asserted).
* IAM: API role = read-only DynamoDB; ingest role = DynamoDB read/write + `ssm:GetParameter` on exactly one parameter; no `*` resources in inline policies (test-asserted).
* API: GET only, throttled, errors return a generic message (details go to CloudWatch), overrides range-checked. CORS lists localhost and the one Amplify origin; CORS is a browser control, not authentication: the API serves public read-only data and has no write route.
* Amplify headers: HSTS, nosniff, frame deny, referrer policy. **No Content-Security-Policy is set**: I could not verify one against a live deployment and a wrong CSP breaks the app.
* No Cognito, WAF or custom domain (all would add cost or scope).

## 7. Monitoring
* Logs: `aws logs tail <IngestLogGroup or ApiLogGroup output> --follow`. Every line is JSON (`level`, `msg`, fields). Failed runs log `ingest_failed` and the function **errors** (alarm + one retry) only when *every* ground fails.
* Usage/cost: *Billing → Cost Explorer*, filter tag `project = fieldwise` (activate the cost-allocation tag first); `aws freetier get-free-tier-usage --profile fieldwise`.
* Stop spending quickly without deleting data: disable the schedule (`aws events disable-rule --name <IngestRuleName output> --profile fieldwise`) and Amplify auto-build.

## 8. Teardown (removes everything this project created)
```powershell
cd infra ; npx cdk destroy --profile fieldwise           # stack, table, functions, log groups
aws amplify delete-app --app-id <appId> --profile fieldwise
aws ssm delete-parameter --name /fieldwise/openaq-api-key --profile fieldwise
# CDK bootstrap leftovers (only if you will not deploy CDK apps again):
#   empty and delete the S3 bucket cdk-hnb659fds-assets-<account>-ap-south-1, delete the CDKToolkit CloudFormation stack
```
