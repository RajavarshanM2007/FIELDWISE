#!/usr/bin/env bash
# Reproduces what AWS Amplify will do (amplify.yml) in a clean temporary copy of the repo — no AWS account, no cloud resources.
# Usage: ./scripts/verify-amplify-build.sh [api-url]     (the URL is only inlined into the bundle to prove VITE_API_URL wiring)
set -euo pipefail
API="${1:-https://example123.execute-api.ap-south-1.amazonaws.com}"
SRC="$(cd "$(dirname "$0")/.." && pwd)"; T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
( cd "$SRC" && git ls-files -co --exclude-standard -z | xargs -0 cp --parents -t "$T" )
cd "$T"
npm ci --cache .npm --prefer-offline --workspace=web --workspace=engine        # preBuild (same flags as amplify.yml)
VITE_API_URL="$API" npm run build -w web                                        # build
test -f web/dist/index.html                                                     # artifacts.baseDirectory = web/dist
grep -rlF "$API" web/dist/assets >/dev/null && echo "OK: VITE_API_URL is inlined into the bundle"
if grep -rlE 'AKIA|X-API-Key' web/dist >/dev/null; then echo "FAIL: credential-like string in build output"; exit 1; fi
echo "OK: Amplify build reproduced; output $(du -sh web/dist | cut -f1)"
