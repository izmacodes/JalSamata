# JalSamata

**Equity-aware valve scheduling with resident-calibrated hydraulics for intermittent piped water supply.**

JalSamata is a decision-support system for municipal water engineers in towns that supply water a few hours a day. It simulates a ward's network with EPANET 2.2 pressure-dependent hydraulics and schedules zone valves so that tail-end and elevated streets get a fairer share. It converts schedules into valveman routes, learns real demand from resident reports, and re-plans after bursts, power cuts and source shortfalls.

> **Decision support only.** JalSamata never operates physical valves, has no actuator integration, and never dispatches tankers without an engineer's approval. The bundled demo ward, its populations and its resident reports are **synthetic**.

## Three surfaces

| Route | User | What it does |
|---|---|---|
| `/engineer` | Municipal engineer | Network map with a time scrubber, equity KPIs, manual vs. optimized schedules, optimize / calibrate / disruption controls, resident-report intelligence, tanker approval |
| `/valveman/:id` | Field operator | Installable offline PWA. One valve operation per screen, Done / Can't do, queued sync, plan-change notices |
| `/r/:street_code` | Any resident | No app, no login. At most 3 taps: water came / low pressure / no water. English, हिन्दी, ಕನ್ನಡ, தமிழ் |

## Quick start

Requirements: Python 3.12, Node 20+.

```bash
# backend
cd backend
python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
PYTHONPATH=. .venv/bin/uvicorn jalsamata.main:app --port 8000     # first start seeds the demo ward

# frontend (second terminal)
cd frontend
npm install
npm run dev            # http://localhost:5173 (proxies /api to :8000)
# or the production build with service worker:
npm run build && npx vite preview --port 4173
```

Or run `./scripts/dev.sh` from the repository root.

Demo credentials (demo mode only; override with env vars, see `docs/ARCHITECTURE.md`):

- Engineer: `engineer` / `jalsamata-demo`
- Valvemen: `vm1` / `1111`, `vm2` / `2222`
- Resident: open `/r/g5` (any street code `a1`…`h8`)

## Tests

```bash
cd backend && .venv/bin/pytest -q                 # 34 unit + API tests
cd frontend && npx playwright test                # 3 browser flows (needs both servers running)
cd backend && PYTHONPATH=. .venv/bin/python scripts/noise_experiment.py        # calibration vs report noise
cd backend && PYTHONPATH=. .venv/bin/python scripts/optimizer_comparison.py    # heuristic vs BO vs NSGA-II
```

## Documentation

- [Project state](PROJECT_STATE.md) — what works, what was verified, known limitations
- [Task tracker](TASK_TRACKER.md)
- [Overview](docs/PROJECT_OVERVIEW.md) · [Requirements](docs/REQUIREMENTS.md) · [Architecture](docs/ARCHITECTURE.md)
- [API](docs/API_SPECIFICATION.md) · [Algorithms](docs/ALGORITHM_DESIGN.md) · [Database](docs/DATABASE_DESIGN.md) · [Test plan & results](docs/TEST_PLAN.md)
