# Test plan and results

All results below were **measured on 2026-12-13** on the synthetic demo ward (64 streets, 8 zones, 8 zone valves, 2 valvemen) on a macOS development machine. They are results on synthetic data, not field validation.

## How to run
```bash
cd backend && .venv/bin/pytest -q                       # unit + API (34 tests, ~85 s)
# browser flows: start the API (:8000) and `npx vite preview --port 4173`, then
cd frontend && npx playwright test                       # 3 flows (~30 s)
cd backend && PYTHONPATH=. .venv/bin/python scripts/noise_experiment.py
cd backend && PYTHONPATH=. .venv/bin/python scripts/optimizer_comparison.py
```

## Automated coverage
| Area | Tests (`backend/tests`, `frontend/e2e`) |
|---|---|
| Equity formulas | hand-computed J_w and S̄_w, Jain bounds, objective penalty, metrics and dry nodes |
| Hydraulics | mass balance vs source capacity; closed zone gets no water; no supply outside the window; elevation inequity exists; a demand multiplier lowers S; invalid networks rejected; all 3 disruptions reduce supply |
| Optimizer | improves the objective; respects window, 5-min grid, quarter turns, full turns, budget; route-feasible |
| Routing | service/travel formulas; OR-Tools serves all events within ±10 min, in order; impossible events reported |
| Trust | trust and n_eff; physically impossible reports rejected; tap-time discount; quorum; outlier discount; reputation direction |
| EnKF | 40 members; multipliers move in the expected direction; bounds; skipped without quorum |
| Disruption / tanker | tanker formula matches an independent recomputation; completed/past events frozen; re-plan < 30 s |
| API / security | 401/403 role matrix; webhook secret; demo endpoints 404 outside demo mode; duplicate counted once; rate limit 429; WebSocket rejects without a token |
| Workflow | optimize → activate → valveman complete (idempotent replay) → inject → calibrate (model updated) → disruption → tanker approve |
| Offline | e2e: SW-controlled reload in offline mode, 2 offline operations queued, auto-sync after reconnection, server state updated; stale-route op remapped after re-plan |
| Resident | e2e: English 2-tap report, Hindi 1-tap duplicate (counted once) |

## Acceptance criteria
| Criterion | Target | Measured | Status |
|---|---|---|---|
| Optimization time (demo ward) | < 60 s | 10.6–10.9 s for 160 EPANET simulations (heuristic); 14 s (BO) | ✅ |
| Resident report visible on console | < 2 s | 36–55 ms (WebSocket, e2e, 3 runs) | ✅ |
| Duplicate reports counted once | — | same device, street and day → `duplicate: true`, count unchanged | ✅ |
| Valveman route usable offline | — | Playwright offline emulation, reload served by the SW | ✅ emulated; ⛔ not yet on a physical phone in airplane mode |
| Queued operations sync after reconnection | — | 2 queued ops synced; engineer state shows done and cant_do | ✅ emulated |
| Calibration moves multipliers in the expected direction | — | 92–100% of perturbed zones at ≤ 10% unreliable reporters | ✅ (see limits) |
| Disruption re-planning | < 30 s | 3.9 s (burst), 5.5 s (power cut), 5.5 s (shortfall); 9.4 s through the API | ✅ |

## Equity results (synthetic ward)
| Schedule | J_w | Mean S | Min zone S | Dry streets |
|---|---|---|---|---|
| Manual baseline (route order, 3 h each) | 0.737 | 59.1% | 13.7% (zone G) | 6 |
| Heuristic optimized (160 sims) | 0.902 | 76.9% | 59.3% | 0 |

## Optimizer comparison (equal budget, shared harness) — `docs/results/optimizer_comparison.md`
| Method | F(x) mean ± sd | J_w | Mean S | Min zone S | Time |
|---|---|---|---|---|---|
| Physics heuristic + local search (live default) | 0.221 ± 0.014 | 0.905 | 0.767 | 0.587 | 10.9 s |
| Bayesian optimization (GP-EI) | **0.552 ± 0.042** | 0.934 | 0.791 | 0.615 | 14.1 s |
| NSGA-II (J_w, mean S) | 0.139 ± 0.023 | 0.904 | 0.761 | 0.457 | 10.4 s |

**Finding:** on this synthetic ward, BO clearly beat the specified live heuristic at equal budget. Most of the F gap comes from the min-node penalty: BO throttles advantaged zones much more deeply. A wider heuristic seed family (disadvantage-proportional durations, deeper throttling) was tried and gave no gain, so it was reverted. BO is offered as an opt-in method; the heuristic remains the default per the specification. This needs re-testing on real networks before any recommendation.

## Calibration robustness vs report noise — `docs/results/noise_experiment.md`
A fraction of devices report uniformly random categories. 3 seeds × 3 days, sequential EnKF with reputation updates. Hidden truth multipliers: B 0.85, C 1.35, E 1.25, H 1.3 (others 1.0).

| Unreliable reporters | RMSE prior | Day 1 | Day 3 (mean ± sd) | Direction correct |
|---|---|---|---|---|
| 0% | 0.193 | 0.143 | 0.139 ± 0.030 | 92% |
| 10% | 0.193 | 0.146 | 0.132 ± 0.024 | 100% |
| 20% | 0.193 | 0.179 | 0.177 ± 0.045 | 50% |
| 30% | 0.193 | 0.202 | 0.237 ± 0.059 | 50% |

**Finding:** calibration helps up to about 10% unreliable reporters. At 20% it is roughly neutral. At 30% it makes estimates **worse** than not calibrating: random reports bias zone means toward 0.5, and three days of reputation learning only partly separates noisy devices (trust ≈ 0.53 noisy vs 0.67 honest after 6 days). The ±0.2 per-run step cap limits the damage. Engineers should watch the discounted-report share before trusting a calibration.

## Benchmark networks
No published benchmark network was reconstructed. The specification PDF that might name them was not available, and fabricating a comparison would be misleading. Validating on a real ward's `.inp` (importable via `POST /api/networks`) is the next step.

## Not yet tested
- Physical-device airplane mode, iOS Safari PWA install, low-end Android performance.
- Native-speaker review of the Hindi, Kannada and Tamil strings.
- Load testing (concurrent residents), PostgreSQL, multi-worker deployment.
- The `.inp` upload endpoint with a real municipal network.
