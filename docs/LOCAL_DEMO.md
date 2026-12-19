# Complete local demo (no AWS account, no cloud resources, no cost)

> **This is local emulation, not an AWS deployment.** Nothing here creates, contacts or bills any AWS resource. The CDK stack in `infra/` still synthesizes (`cd infra && npx cdk synth`) and is ready to deploy when you decide to.

## Start everything
```powershell
npm install
npm run demo          # local API on :8787 + web app on :5173 (the web app is pointed at the local API)
```
Open http://localhost:5173. In **Vellore Live** and **Chennai** the app reads from the local API by default (`npm run demo` sets `VITE_API_URL`). The source switch is labelled **"Local API (emulation, not AWS)"** — the API reports where it runs, so the label only says "AWS Lambda + DynamoDB" when it really is. If the API is unreachable the app says so and falls back to the bundled snapshot.

For a live ingest instead of the bundled snapshot (a free OpenAQ key, read inside the process, never printed):
```powershell
$env:OPENAQ_API_KEY = [Environment]::GetEnvironmentVariable("OPENAQ_API_KEY","User")
npm run demo
```
Only the API: `npm run demo:api`. Quick check: `curl http://localhost:8787/grounds`.

## How the AWS services are represented
| AWS service (in `infra/lib/stack.ts`) | Locally |
|---|---|
| EventBridge `rate(30 min)` | `setInterval` every 30 min calling the same `ingest()` (only with `OPENAQ_API_KEY`) |
| Lambda `ingest` / `api` | the same handler code (`backend/src/service.ts`, `api.ts`) |
| API Gateway HTTP API | `backend/src/local.ts`: a Node HTTP server that feeds the handler an API-Gateway-v2-shaped event (routes, 400/404/405 handling, CORS) |
| DynamoDB single table | `MemoryStore`, implementing the same `Store` interface as `DynamoStore` (data is lost on restart) |
| SSM SecureString key | the `OPENAQ_API_KEY` environment variable |
| CloudWatch | console logs |

Without a key the store is seeded from `web/public/live-snapshot.json` (real readings with their real timestamps). They are old, so the engine correctly **abstains** — it does not pretend they are fresh.

## What this does not prove
* `DynamoStore`, IAM, API Gateway throttling and the Lambda runtime have **not** been exercised on real AWS.
* The in-memory store has no TTL or persistence.
