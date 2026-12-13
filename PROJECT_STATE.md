# Project state — 2026-12-13

## Summary
JalSamata was built **from an empty directory**: no prior repository or specification PDF existed in the workspace, so there was no existing functionality to preserve. All 8 engineering modules and all 3 user surfaces are implemented, integrated, and verified by 34 backend tests and 3 browser end-to-end flows. Every result is on a **synthetic** demo ward.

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

## Known limitations (disclosed)
1. **Calibration robustness:** good up to ~10% unreliable reporters; worse than no calibration at 30% (TEST_PLAN.md).
2. **Optimizer:** the specified live heuristic is beaten by Bayesian optimization at equal budget on the demo ward (F 0.22 vs 0.55). BO is exposed as opt-in.
3. **Synthetic data only.** The demo ward, populations and reports are invented, and coordinates are display-only. No real network has been run.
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
- Optional: OpenStreetMap tiles (map toggle, off by default).
- No credentials are required to run the demo.

## Next exact steps
1. Obtain a real ward `.inp` with zone assignments, import it via `POST /api/networks`, and re-run both experiment scripts.
2. Test the valveman PWA on a physical Android phone in airplane mode; test install on iOS Safari.
3. Get native-speaker review of the resident strings; add printable QR sheets per street.
4. Investigate closing the heuristic–BO gap (e.g. a throttling line-search phase), or promote BO after real-network validation.
5. Improve calibration robustness above 10% noise, e.g. a contamination-aware observation model E[y] = (1−ε)S + ε/2 with ε estimated per zone.
6. Add Alembic migrations; Redis for the hub and rate limits before multi-worker deployment.
