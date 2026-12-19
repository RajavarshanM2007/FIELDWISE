#!/usr/bin/env bash
# FALLBACK ONLY. The intended path is Amplify connected to GitHub (see docs/DEPLOYMENT.md, step 5), which uses ./amplify.yml.
# Manual AWS Amplify Hosting deployment of the built web app (no Git connection needed).
# Usage:  API_URL=https://xxxx.execute-api.<region>.amazonaws.com ./scripts/deploy-web.sh
# Requires AWS credentials (`aws login` or `aws configure`). First run creates the Amplify app; later runs reuse it.
# NOT yet run against a real account by the author — treat as a starting point and read the output.
set -euo pipefail
: "${API_URL:?Set API_URL to the ApiUrl output of the CDK stack}"
APP_NAME="${APP_NAME:-fieldwise}"; BRANCH="${BRANCH:-main}"

APP_ID=$(aws amplify list-apps --query "apps[?name=='$APP_NAME'].appId | [0]" --output text)
if [ "$APP_ID" = "None" ] || [ -z "$APP_ID" ]; then
  APP_ID=$(aws amplify create-app --name "$APP_NAME" --query app.appId --output text)
  aws amplify create-branch --app-id "$APP_ID" --branch-name "$BRANCH" >/dev/null
fi

VITE_API_URL="$API_URL" npm run build -w web
rm -f web/dist.zip
( cd web/dist && { if command -v zip >/dev/null; then zip -qr ../dist.zip . ; else tar -a -cf ../dist.zip . ; fi; } )

read -r JOB_ID UPLOAD_URL < <(aws amplify create-deployment --app-id "$APP_ID" --branch-name "$BRANCH" --query '[jobId,zipUploadUrl]' --output text)
curl -sS -T web/dist.zip "$UPLOAD_URL"
aws amplify start-deployment --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" >/dev/null
DOMAIN=$(aws amplify get-app --app-id "$APP_ID" --query app.defaultDomain --output text)
echo "Deployed. URL: https://$BRANCH.$DOMAIN  (allow ~1 minute)"
