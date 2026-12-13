#!/usr/bin/env bash
# Start the JalSamata API (port 8000) and the Vite dev server (port 5173).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/backend"
if [ ! -d .venv ]; then python3.12 -m venv .venv && .venv/bin/pip install -q -r requirements.txt; fi
PYTHONPATH=. .venv/bin/uvicorn jalsamata.main:app --host 127.0.0.1 --port 8000 &
API_PID=$!
trap 'kill $API_PID 2>/dev/null' EXIT
cd "$ROOT/frontend"
[ -d node_modules ] || npm install
npm run dev
