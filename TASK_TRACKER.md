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

## Open
- [ ] Physical-device airplane-mode test of the valveman PWA
- [ ] Native-speaker review: hi / kn / ta
- [ ] Printable street QR sheets
- [ ] Real ward network import and validation
- [ ] Improve calibration robustness > 10% noise
- [ ] Heuristic vs BO gap
- [ ] Alembic migrations; Redis for multi-worker
- [ ] e2e coverage: plan-change modal, resident offline queue
