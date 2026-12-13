# JalSamata

**Equity-aware valve scheduling with resident-calibrated hydraulics for intermittent piped water supply.**

JalSamata is a decision-support system for municipal water engineers in towns that supply water a few hours a day. It simulates a ward's network with EPANET 2.2 pressure-dependent hydraulics and schedules zone valves so that tail-end and elevated streets get a fairer share. It converts schedules into valveman routes, learns real demand from resident reports, and re-plans after bursts, power cuts and source shortfalls.

> **Decision support only.** JalSamata never operates physical valves, has no actuator integration, and never dispatches tankers without an engineer's approval.

## Two bundled networks

| Network | Data | Notes |
|---|---|---|
| **Saptapur, Dharwad** (Hubballi-Dharwad, Karnataka) | **Real** OpenStreetMap streets and landmarks, SRTM 30 m terrain, WorldPop 2020 population. **Inferred** pipes, ESR, diameters and zones | 119 streets, 15,468 residents, 711–748 m ground. Opens on satellite imagery. See [docs/REAL_DATA.md](docs/REAL_DATA.md) |
| **Demo Ward 7** | Fully **synthetic** | Reference network for tests and experiments |

Dharwad's municipal pipe GIS is not public, so the Saptapur pipe network is an engineering inference laid along real streets. It is not the HDMC network. Valveman identities and resident reports are synthetic on both networks.

## Three surfaces

| Route | User | What it does |
|---|---|---|
| `/engineer` (+ `/reports`, `/schedules`, `/audit`, `/data`, `/help`) | Municipal engineer | App shell with sidebar, global search (`/`), live notifications and account menu. Pages: **Overview** (map, KPIs, rule-based insights, actions), **Resident reports** (filter/sort/paginate/CSV, detail drawer), **Schedules** (compare, activate, CSV), **Audit log**, **Data & methods** (provenance + honest method classification), **Help**. Overview: satellite / Sentinel-2 / street / schematic map with 3D terrain and a time scrubber; streets coloured by satisfaction, pressure or elevation; equity KPIs; manual vs. optimized schedules; terrain & hydraulic-grade profile; optimize, calibrate and disruption controls; resident-report intelligence; tanker approval; data provenance |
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
- Valvemen: demo ward `vm1` / `1111`, `vm2` / `2222`; Saptapur, Dharwad `vm3` / `3333`, `vm4` / `4444`
- Resident: demo ward `/r/g5` (street codes `a1`…`h8`); Saptapur `/r/sp-b16` (codes `sp-a1`…)

Basemaps and 3D terrain need internet; the network, hydraulics and every other feature work offline.

## Tests

```bash
cd backend && .venv/bin/pytest -q                 # 41 unit + API + real-data tests
cd frontend && npx playwright test                # 5 browser flows (needs both servers running)
cd backend && PYTHONPATH=. .venv/bin/python scripts/noise_experiment.py        # calibration vs report noise
cd backend && PYTHONPATH=. .venv/bin/python scripts/optimizer_comparison.py    # heuristic vs BO vs NSGA-II
```

## Documentation

- [Project state](PROJECT_STATE.md) — what works, what was verified, known limitations
- [Task tracker](TASK_TRACKER.md)
- [Overview](docs/PROJECT_OVERVIEW.md) · [Requirements](docs/REQUIREMENTS.md) · [Architecture](docs/ARCHITECTURE.md)
- [Real-location data: sources, assumptions, limits](docs/REAL_DATA.md)
- [API](docs/API_SPECIFICATION.md) · [Algorithms](docs/ALGORITHM_DESIGN.md) · [Database](docs/DATABASE_DESIGN.md) · [Test plan & results](docs/TEST_PLAN.md)
