# Requirements and implementation status

Status key:

- ✅ **verified**: implemented and covered by an automated test, or a measurement recorded in TEST_PLAN.md
- 🟡 **implemented, unverified**: works, but has no dedicated automated test, or was verified only by inspection
- ⛔ **not implemented**
- ➖ **out of MVP scope**

## Resident experience (`/r/:street_code`)
| Requirement | Status | Evidence |
|---|---|---|
| No account, no install, QR/SMS link | ✅ | e2e resident flow |
| Expected supply window | ✅ | e2e (window read from the live schedule) |
| Three actions, ≤ 3 taps | ✅ | e2e: 2 taps (low pressure + time), 1 tap (no water) |
| Optional tap time | ✅ | e2e |
| Confirmation and neighbour count | ✅ | e2e |
| English / Hindi / Kannada / Tamil | ✅ / 🟡 | Hindi verified in e2e; translations **need native-speaker review** |
| Anonymous device token, duplicate prevention | ✅ | API and e2e tests |
| Rate limiting | ✅ | `test_report_rate_limit` |
| Poor network: queue and retry | 🟡 | localStorage queue implemented, not covered by e2e |
| QR code generation for streets | ⛔ | links work; printable QR sheets not built |

## Valveman experience (`/valveman/:id`)
| Requirement | Status | Evidence |
|---|---|---|
| Installable PWA (manifest, icons, SW) | 🟡 | manifest and SW verified in the build; install prompt not tested on a device |
| Offline route via SW + IndexedDB | ✅ | e2e: reload while offline still renders the route |
| One operation per screen: valve, landmark, target time, action, turns, countdown, travel, progress | ✅ | e2e screenshots |
| Done / Can't do with 4 reasons, no text entry | ✅ | e2e |
| Local queue, sync on reconnection | ✅ | e2e: 2 operations made offline → synced → visible in engineer state |
| New-plan notification with per-step diff | 🟡 | server diff tested (route versions); UI modal not covered by e2e |
| Queued op after re-plan applies to the live plan | ✅ | `test_offline_op_after_replan_is_remapped` |
| Physical-device airplane-mode test | ⛔ | only Playwright network emulation so far |

## Engineer console (`/engineer`)
| Requirement | Status |
|---|---|
| Map: nodes, pipes, valves, zones, reports, satisfaction colouring, routes, tanker drops | ✅ (screenshot review) |
| Elevation shown | 🟡 tooltip only |
| KPIs: J_w, mean S, min zone S, dry nodes, events on time, deficit | ✅ |
| Manual vs optimized side by side; 24 h scrubber; event detail | ✅ |
| Optimize / Calibrate / Disruption controls with job progress | ✅ (Optimize in e2e; others in API tests) |
| Reports: accepted / discounted / rejected, trust, noise, multiplier change | ✅ |
| Tanker panel with human approval | ✅ (API test: valveman 403, engineer approve) |

## Engineering modules
| Module | Status | Notes |
|---|---|---|
| 1 Hydraulic simulator (WNTR/EPANET PDA, .inp import, validation) | ✅ | |
| 2 Equity engine | ✅ | independent formula tests |
| 3 Heuristic + local search | ✅ | 10.6–10.9 s measured |
| 3b Bayesian optimization (benchmark, opt-in live) | ✅ | |
| 3c NSGA-II (offline benchmark) | ✅ | |
| 4 OR-Tools routing | ✅ | |
| 5 Report trust engine | ✅ | |
| 6 EnKF demand calibration | ✅ | robust only up to ~10% unreliable reporters (see TEST_PLAN) |
| 6b Pipe-roughness calibration | ➖ | future/offline per spec |
| 7 Disruption re-planning | ✅ | 4–10 s measured |
| 8 Tanker deficit engine | ✅ | |

## Platform
| Requirement | Status |
|---|---|
| JWT auth, roles, bcrypt | ✅ |
| Hashed resident identifiers | ✅ |
| Audit logging | 🟡 (written; no UI beyond `/api/audit`) |
| Demo endpoints disabled outside demo mode | ✅ |
| IVR / WhatsApp webhooks | ✅ simulated; no real provider connected |
| PostgreSQL / PostGIS | ➖ schema-compatible; not exercised |
| Database migrations (Alembic) | ⛔ |
