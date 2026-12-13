# Architecture

```
 Resident phone ─┐        ┌─────────────── FastAPI (uvicorn, single process) ──────────────┐
 (/r/:street)    │  HTTPS │  api/field.py   resident · valveman · webhooks · demo · WS      │
 Valveman PWA  ──┼───────▶│  api/engineer.py auth · networks · schedules · jobs · calib ... │
 (/valveman/:id) │  /api  │  services.py    domain glue (DB ⇄ engines), schedule activation │
 Engineer SPA  ──┘  + WS  │  hub.py         WebSocket fan-out + ThreadPool job runner       │
 (/engineer)              │  ── engines ─────────────────────────────────────────────────── │
                          │  hydraulics/simulator.py  WNTR → EPANET 2.2 PDA                 │
                          │  equity.py · optimizer/heuristic.py · optimizer/benchmarks.py   │
                          │  routing.py (OR-Tools) · trust.py · calibration.py (EnKF)       │
                          │  disruption.py (re-plan + tanker)                               │
                          │  models.py (SQLModel) ──▶ SQLite (WAL)  [PostgreSQL-ready]      │
                          └─────────────────────────────────────────────────────────────────┘
```

## Frontend (`frontend/`)
- React 19, TypeScript, Vite 8, Tailwind 4, MapLibre GL 6, Recharts 3, Framer Motion, idb-keyval, vite-plugin-pwa (Workbox `generateSW`).
- The bundle is code-split per surface. The resident page loads React, the router and a 13 kB page chunk; MapLibre and Recharts load only for `/engineer`.
- **Offline.** The service worker precaches the app shell, including the MapLibre worker. The valveman route is cached in IndexedDB and operations go into a durable IndexedDB queue that is replayed on `online`, every 30 s, or on load. Resident reports queue in `localStorage` when the network fails.
- **Map:** no external basemap by default (works offline, sends nothing to third parties). The optional "Street map" toggle loads OpenStreetMap tiles.

## Backend
- **Jobs:** optimize, calibrate and disruption run in a two-thread pool. Each job clones its own `HydraulicModel`, since WNTR models aren't re-entrant. Progress is persisted in `job` and pushed over WebSockets. Clients fall back to polling `/jobs/{id}`.
- **Simulation cache:** `/state` caches simulations keyed by (windows, multipliers, disruptions).
- **Demo clock:** in demo mode the service time of day is controllable (`/demo/clock`). Otherwise it is IST wall time.

## Configuration (environment)
| Variable | Default | Purpose |
|---|---|---|
| `JALSAMATA_DATABASE_URL` | `sqlite:///backend/data/jalsamata.db` | SQLModel URL (PostgreSQL supported by SQLAlchemy) |
| `JALSAMATA_DEMO_MODE` | `true` | enables `/demo/*`; **set false in production** |
| `JALSAMATA_JWT_SECRET` | random per process | **set explicitly in production** (otherwise tokens break on restart) |
| `JALSAMATA_IDENTITY_SALT` | demo value | HMAC key for device/phone hashing; **change in production** |
| `JALSAMATA_WEBHOOK_SECRET` | `demo-webhook-secret` | IVR/WhatsApp gateway shared secret |
| `JALSAMATA_ENGINEER_USER` / `_PASSWORD`, `JALSAMATA_VM1_PIN`, `_VM2_PIN` | demo values | seeded accounts |
| `JALSAMATA_CORS_ORIGINS` | localhost:5173 | allowed origins |
| `JALSAMATA_LPCD`, `TAU`, `MU`, `OPT_BUDGET`, `WALK_KMH`, `BICYCLE_KMH`, `TW_TOL_MIN`, `ENKF_*`, `LIFELINE_S`, `TANKER_L` … | see `config.py` | engineering assumptions |

## Deployment
1. `cd frontend && npm ci && npm run build`. FastAPI then serves `frontend/dist`, with SPA fallback.
2. Set the production variables above, with `DEMO_MODE=false`.
3. Run `uvicorn jalsamata.main:app --host 0.0.0.0 --port 8000 --workers 1` behind a TLS reverse proxy that forwards WebSocket upgrades.

   Use **one worker**: the WebSocket hub, job pool and rate limiter are in-process. Scaling out needs Redis (pub/sub and rate limits) plus a task queue.
4. Service workers require HTTPS (localhost is exempt).

## Security model
- Engineers use username + password (bcrypt). Valvemen use ID + PIN.
- HS256 JWT. Role checks on every endpoint; valvemen can access only their own route.
- Residents are anonymous. Device tokens and phone numbers are stored only as HMAC-SHA256.
- Rate limits cover login, reports and webhooks. Webhooks need a shared secret. Pydantic validates every input. Upload sizes are capped.
- The audit log records logins, imports, optimizations, activations, step completions, calibrations, disruptions, tanker decisions and demo actions.
- Physical safety: no actuator integration. Tanker dispatch is a recorded human decision.
