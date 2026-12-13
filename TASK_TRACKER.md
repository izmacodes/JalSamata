# Task tracker

| # | Phase / task | Status |
|---|---|---|
| 1 | Repository audit (workspace was empty; no spec PDF present) | ✅ done |
| 2 | Requirements and gap analysis → docs/REQUIREMENTS.md | ✅ done |
| 3 | Architecture and DB design | ✅ done |
| 4 | Design system and three surfaces | ✅ done |
| 5 | Hydraulic engine (WNTR/EPANET PDA) and equity metrics | ✅ verified |
| 6 | Heuristic optimizer and OR-Tools routing | ✅ verified |
| 6b | BO and NSGA-II benchmarks on the shared harness | ✅ verified |
| 7 | Resident reporting, trust engine, EnKF | ✅ verified (noise limits disclosed) |
| 8 | Disruption re-planning and tanker engine | ✅ verified |
| 9 | Frontend/backend integration, WebSockets, jobs | ✅ verified (e2e) |
| 10 | Tests: 34 backend, 3 e2e, noise and optimizer experiments | ✅ done |
| 11 | Demo mode, cached fallback, documentation | ✅ done |
| 12 | Real-location network: Saptapur, Dharwad (OSM streets, SRTM terrain, WorldPop population; inferred pipes) | ✅ verified (6 unit + 1 API + 1 e2e) |
| 13 | Satellite / Sentinel-2 / street basemaps, 3D terrain, colour modes, network switcher | ✅ verified (e2e + screenshots) |
| 15 | Product UI pass: design language, app shell (nav, search, notifications, account menu), Reports / Schedules / Audit / Data & methods / Help pages, rule-based insights, responsive fixes | ✅ verified (e2e + screenshots) |
| 14 | Terrain & hydraulic-grade profile (API + chart), Data/provenance tab, landing page redesign | ✅ verified |

## Open
- [ ] Physical-device airplane-mode test of the valveman PWA
- [ ] Native-speaker review: hi / kn / ta
- [ ] Printable street QR sheets
- [ ] Real ward network import and validation (the Saptapur pipes are inferred; a utility `.inp` is still needed)
- [ ] More real areas, e.g. a Hubballi ward; a bbox → area wizard in the console
- [ ] Improve calibration robustness > 10% noise
- [ ] Heuristic vs BO gap
- [ ] Alembic migrations; Redis for multi-worker
- [ ] e2e coverage: plan-change modal, resident offline queue
