# Project state — 2026-12-13

## Summary
JalSamata was built **from an empty directory**: no prior repository or specification PDF existed in the workspace, so there was no existing functionality to preserve. All 8 engineering modules and all 3 user surfaces are implemented, integrated, and verified by 41 backend tests and 4 browser end-to-end flows.

There are two networks:
- the **synthetic** demo ward;
- **Saptapur, Dharwad** (Hubballi-Dharwad), built from **real** OpenStreetMap streets, SRTM terrain and WorldPop population. Its pipe network is **inferred**, because the municipal pipe GIS is not public. See docs/REAL_DATA.md.

## Verified (automated test or recorded measurement)
- **Hydraulics:** EPANET 2.2 PDA via WNTR, `.inp` import and validation, zone valves, source window, burst / power cut / shortfall.
- **Equity metrics:** J_w, S̄_w, F(x), dry nodes, deficit.
- **Optimizer:** heuristic + local search, 10.9 s. Bayesian optimization (opt-in) and NSGA-II benchmarks.
- **Routing:** OR-Tools VRPTW routes, all events within ±10 min.
- **Resident reports:** web, plus simulated IVR and WhatsApp. Duplicate prevention, rate limiting, hashed identity.
- **Trust and calibration:** trust engine, EnKF calibration updating the live model, reputation updates.
- **Disruptions:** re-planning with frozen completed events in 4–10 s; route versioning with change lists.
- **Tankers:** deficit estimates with human approval.
- **Engineer console:** map, scrubber, KPIs, schedule comparison, all panels, live WebSocket feed (report → console in 36–55 ms).
- **Valveman PWA:** offline reload (service worker + IndexedDB), offline Done / Can't do, auto-sync after reconnection (Playwright offline emulation).
- **Platform:** JWT and roles; demo endpoints disabled outside demo mode.
- **Real-location network (Saptapur, Dharwad):**
  - Size: 119 junctions, 13.0 km of street mains, 8 contiguous zones, 15,468 residents.
  - Build: offline and deterministic (proved by tests that block sockets).
  - Baseline vs optimizer: J_w 0.683 → 0.936, worst zone 24% → 63%, dry streets 19 → 2, in 10–11 s.
  - Valvemen vm3/vm4 get OR-Tools routes. The resident page labels the supply times as simulated, not official.
- **Map and analysis UI:**
  - Network switcher.
  - Satellite (Esri), Sentinel-2 (EOX), OSM street and schematic basemaps, plus 3D terrain. Tiles were checked by screenshots; e2e tests don't depend on tile servers.
  - Satisfaction, pressure and elevation colour modes.
  - Terrain & hydraulic-grade profile, manual vs live (`/networks/{id}/profile`).
  - Data tab with provenance and licences.
  - Redesigned landing page.
- **Product UI (design pass, 2026-12-13):** "hydro-cartographic" design language (Manrope, Lucide icons, navy + water accent, contour motif) across landing, sign-in and console.
  - Engineer app shell: sidebar, header search, notifications, account menu, mobile drawer.
  - New pages: Resident reports (filters, sorting, pagination, CSV, detail drawer), Schedules (compare, activate, CSV), Audit log (search, filters, CSV), Data & methods (classifies every method as physics, deterministic optimization, statistical or rule-based — there is no trained ML model and no generative AI), Help.
  - Rule-based insights on Overview, labelled as deterministic checks.
  - Verified by 5 Playwright flows and screenshots at 1440 px and 390 px.

## Known limitations (disclosed)
1. **Calibration robustness:** good up to ~10% unreliable reporters; worse than no calibration at 30% (TEST_PLAN.md).
2. **Optimizer:** the specified live heuristic is beaten by Bayesian optimization at equal budget on the demo ward (F 0.22 vs 0.55). BO is exposed as opt-in.
3. **No utility network yet.** The demo ward is fully synthetic.
   - The Saptapur network has real streets, terrain and population, but inferred pipes, ESR, capacity and zones. It is not the HDMC network.
   - Resident reports and valveman identities are synthetic everywhere.
   - SRTM (30 m surface model) and WorldPop (1 km, 2020 model) add their own uncertainty.
4. **Offline testing:** emulated in headless Chromium, not on a physical phone in airplane mode.
5. **Translations:** Hindi, Kannada and Tamil strings are drafts and need native-speaker review.
6. **Single-process backend:** WebSocket hub, job pool and rate limiter are in-memory, so run 1 worker.
7. **Schema migrations:** none yet; uses `create_all`.
8. **Webhooks:** IVR/WhatsApp are simulated endpoints; no provider is connected.
9. **Model scope:** one open window per valve per day. Bursts are modelled as isolating the pipe (leak losses before isolation are ignored).
10. **"Closed" valves:** represented as K = 10⁹ TCVs to avoid an EPANET PDA artefact with isolated sub-networks (ALGORITHM_DESIGN §1).

## External dependencies
- Python: WNTR 1.5 (bundles EPANET 2.2), OR-Tools, FastAPI, SQLModel, NumPy/SciPy, python-jose, bcrypt.
- Node: React 19, Vite 8, Tailwind 4, MapLibre 6, Recharts 3, Framer Motion, vite-plugin-pwa, Playwright.
- Optional basemap tiles, fetched by the browser with no keys: Esri World Imagery, EOX Sentinel-2 cloudless, OpenStreetMap, Mapzen terrain tiles (AWS).
- One-off data refresh only (`realdata/fetch.py`): the OSM API, the OpenTopoData API, the WorldPop GeoTIFF, and rasterio (`requirements-realdata.txt`). The cached data is committed, so runtime needs none of these.
- No credentials are required to run the demo.

## Next exact steps
1. Obtain a real ward `.inp` with zone assignments (e.g. from HDMC/KUIDFC for Dharwad), import it via `POST /api/networks`, and compare it with the inferred Saptapur network. Then re-run both experiment scripts.
2. Test the valveman PWA on a physical Android phone in airplane mode; test install on iOS Safari.
3. Get native-speaker review of the resident strings; add printable QR sheets per street.
4. Investigate closing the heuristic–BO gap (e.g. a throttling line-search phase), or promote BO after real-network validation.
5. Improve calibration robustness above 10% noise, e.g. a contamination-aware observation model E[y] = (1−ε)S + ε/2 with ε estimated per zone.
6. Add Alembic migrations; Redis for the hub and rate limits before multi-worker deployment.
