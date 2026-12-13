#!/usr/bin/env bash
# Start the JalSamata API (port 8000, auto-reloads on backend code changes) and the
# Vite dev server (port 5173). Ctrl+C stops both.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

for port in 8000 5173; do
  if lsof -ti "tcp:$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use (an earlier dev.sh?). Stop it first, e.g.:"
    echo "  kill \$(lsof -ti tcp:$port -sTCP:LISTEN)"
    exit 1
  fi
done

cd "$ROOT/backend"
if [ ! -d .venv ]; then python3.12 -m venv .venv && .venv/bin/pip install -q -r requirements.txt; fi
PYTHONPATH=. .venv/bin/uvicorn jalsamata.main:app --host 127.0.0.1 --port 8000 \
  --reload --reload-dir jalsamata &
API_PID=$!
trap 'kill $API_PID 2>/dev/null' EXIT

printf "Waiting for the API"
for _ in $(seq 1 120); do
  curl -sf -o /dev/null http://127.0.0.1:8000/api/health && break
  kill -0 $API_PID 2>/dev/null || { echo; echo "API failed to start (see output above)."; exit 1; }
  printf "."; sleep 0.5
done
echo " ready."

cd "$ROOT/frontend"
[ -d node_modules ] || npm install
npm run dev
