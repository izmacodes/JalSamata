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
                          │  realdata/ build.py (OSM+SRTM+WorldPop → inferred EPANET net)   │
                          │            fetch.py (one-off download into sources/, cached)    │
                          │  models.py (SQLModel) ──▶ SQLite (WAL)  [PostgreSQL-ready]      │
                          └─────────────────────────────────────────────────────────────────┘
```

## Frontend (`frontend/`)
- React 19, TypeScript, Vite 8, Tailwind 4, MapLibre GL 6, Recharts 3, Framer Motion, lucide-react icons, Manrope (self-hosted via @fontsource), idb-keyval, vite-plugin-pwa (Workbox `generateSW`).
- **Design language ("hydro-cartographic"):**
  - deep navy ink with water blue as the only accent;
  - a topographic contour motif on the brand surfaces only (landing hero, login, sidebar);
  - status colours reserved: red = dry/critical, amber = warning, green = satisfied;
  - tokens in `src/index.css` (`panel`, `pop`, `input`, `btn-*`, `chip`, `label`, `h-title`).
- **Engineer app shell (`pages/engineer/Shell.tsx`):**
  - sidebar navigation with an active indicator; on mobile it becomes a drawer;
  - header with page title, network switcher, data-class badge, global search, demo clock, live status, notifications and account menu;
  - one console WebSocket for all pages; shared state through `context.tsx`.
- **Pages:** `Overview` (map, KPIs, rule-based insights, action tabs), `ReportsPage`, `SchedulesPage`, `AuditPage`, `DataPage` (provenance and method classification), `HelpPage`. Tables use `components/table.tsx` (sort, paginate, client-side CSV export).
- **Global search** covers streets, zones and valves; `/` focuses it, and choosing a result flies the map there with a labelled pin.
- **Notifications** come from live console events (reports, activations, field steps, calibration, re-plans, job failures). They are stored in `localStorage` (last 40) and can be marked read or cleared.
- The bundle is code-split per surface. The resident page loads React, the router and a 13 kB page chunk; MapLibre and Recharts load only for `/engineer`.
- **Offline.** The service worker precaches the app shell, including the MapLibre worker. The valveman route is cached in IndexedDB and operations go into a durable IndexedDB queue that is replayed on `online`, every 30 s, or on load. Resident reports queue in `localStorage` when the network fails.
- **Map:** a basemap switcher offers Schematic (no tiles, works offline), Streets (OSM raster), Satellite (Esri World Imagery) and Sentinel-2 (EOX cloudless 2021). An optional 3D terrain mode uses Mapzen terrain tiles on AWS with hillshade and 3× exaggeration.
  - Synthetic networks open in Schematic, because their coordinates are only a display anchor. Real-geometry networks open on Satellite.
  - Tiles are fetched directly by the browser from the providers (no keys needed). Attribution is shown on the map and in the Data tab.
  - Streets can be coloured by satisfaction, pressure (at the scrub time) or ground elevation.
- **Terrain & hydraulic-grade profile:** `/networks/{id}/profile` returns the pipe path from the source to a street. The chart draws ground, the full-service line and the manual-vs-live grade lines at the scrub time.
- **Networks:** the console header switches networks (choice kept in `localStorage`). The data-class badge and the Data tab state what is real and what is inferred or synthetic.

## Backend
- **Jobs:** optimize, calibrate and disruption run in a two-thread pool. Each job clones its own `HydraulicModel`, since WNTR models aren't re-entrant. Progress is persisted in `job` and pushed over WebSockets. Clients fall back to polling `/jobs/{id}`.
- **Simulation cache:** `/state` and `/profile` cache simulations keyed by (network file, windows, multipliers, disruptions).
- **Networks at demo reset:** the synthetic ward (`hydraulics/demo_ward.py`), and every area in `seed.REAL_AREAS`, built offline by `realdata/build.py` from the committed source cache. Each network gets its own valvemen (vm1/vm2 for the ward, vm3/vm4 for Saptapur), manual baseline and routes.
- **Demo clock:** in demo mode the service time of day is controllable (`/demo/clock`). Otherwise it is IST wall time.

## Configuration (environment)
| Variable | Default | Purpose |
|---|---|---|
| `JALSAMATA_DATABASE_URL` | `sqlite:///backend/data/jalsamata.db` | SQLModel URL (PostgreSQL supported by SQLAlchemy) |
| `JALSAMATA_DEMO_MODE` | `true` | enables `/demo/*`; **set false in production** |
| `JALSAMATA_JWT_SECRET` | random per process | **set explicitly in production** (otherwise tokens break on restart) |
| `JALSAMATA_IDENTITY_SALT` | demo value | HMAC key for device/phone hashing; **change in production** |
| `JALSAMATA_WEBHOOK_SECRET` | `demo-webhook-secret` | IVR/WhatsApp gateway shared secret |
| `JALSAMATA_ENGINEER_USER` / `_PASSWORD`, `JALSAMATA_VM1_PIN` … `_VM4_PIN` | demo values | seeded accounts |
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
