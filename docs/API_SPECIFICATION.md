# API specification

Base path `/api`. Interactive OpenAPI docs: `http://localhost:8000/docs`. Errors use `{"detail": "..."}` with standard status codes:

- 401: missing or invalid token
- 403: wrong role
- 404: not found
- 409: state conflict
- 422: validation
- 429: rate limited (with `Retry-After`)

Auth: `Authorization: Bearer <JWT>` (HS256, 12 h). Roles are `engineer` and `valveman`. Resident endpoints are public, rate-limited and anonymous.

## Auth
| Method | Path | Role | Notes |
|---|---|---|---|
| POST | `/auth/login` | public | `{username, password}` → `{access_token, role, valveman_id}`. 10/min per IP |

## Networks
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/networks` | engineer | list with `data_class` (`synthetic` \| `real-geometry-inferred-network` \| `imported`) and `area` |
| POST | `/networks` | engineer | multipart `name`, `inp` (.inp ≤ 20 MB), `zones` (JSON). Validated with EPANET before storage; 422 on invalid |
| GET | `/networks/{id}/state` | engineer | geometry (pipe `coords` include street-following vertices; `trunk` flag), zones and multipliers, manual and live plan simulations (metrics, per-node S, 15-min timeline), events, disruptions, assumptions; `network` carries `data_class`, `area`, `provenance` (source URLs, retrieval time, licence) and `summary` |
| GET | `/networks/{id}/profile?node=&plan=active\|manual` | engineer | ground and hydraulic-grade longitudinal section along the shortest pipe path from the source to `node`: per path point `dist_m`, `ground_m`, `pressure_m[]` (15-min steps; EPANET values, negative = grade below ground) |

## Schedules and jobs
| Method | Path | Role | Notes |
|---|---|---|---|
| POST | `/schedules/optimize` | engineer | `{network_id, base_schedule_id?, sim_budget?, method: "heuristic"\|"bayesian"}` → 202 `{job_id}`. Creates a **draft** |
| GET | `/schedules?network_id=` | engineer | today's schedules |
| GET | `/schedules/{id}` | engineer | windows, metrics, optimizer detail |
| POST | `/schedules/{id}/activate` | engineer | makes it live, carries over completed events, solves routes, notifies valvemen |
| GET | `/jobs/{id}` | engineer | `{status: queued\|running\|done\|failed, progress, result, error}` |
| WS | `/ws/jobs/{id}?token=` | engineer | progress and status messages |

## Valveman
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/valveman/{id}/route` | that valveman or engineer | route version, steps, changes since the previous version, service clock |
| POST | `/route-steps/{id}/complete` | that valveman or engineer | `{status: done\|cant_do, reason?: stuck\|blocked\|no_access\|other, client_op_id?, completed_at?}`. Idempotent on `client_op_id`; a reason is required for `cant_do`. Steps of a superseded route are remapped to the live plan |
| GET | `/valvemen?network_id=` | engineer | all routes |
| WS | `/ws/valveman/{id}?token=` | that valveman or engineer | `plan_updated` with the change list |

## Residents (public)
| Method | Path | Notes |
|---|---|---|
| GET | `/r/{street_code}/today` | street, expected window, today's counts, `synthetic_network`, `data_class` (UI labels simulated times as not official) |
| POST | `/reports` | `{street_code, category: water_came\|low_pressure\|no_water, device_token (16–128 chars), tap_time_min?}` → `{duplicate, counts}`. Limits: 6/min per device, 30/min per IP |
| POST | `/webhooks/ivr` | **simulated** gateway. Header `X-Webhook-Secret`; form `caller, street_code, digits(1/2/3)` |
| POST | `/webhooks/whatsapp` | **simulated**. Header `X-Webhook-Secret`; form `sender, body="<street> <1\|2\|3\|came\|low\|no>"` |

## Engineer intelligence
| Method | Path | Notes |
|---|---|---|
| GET | `/reports?network_id=` | re-assessed reports with status, weight, reasons, reporter trust; per-zone summary |
| POST | `/calibration/run` | `{network_id}` → job. EnKF; applies the posterior to zone multipliers and updates reputations |
| GET | `/calibration/runs?network_id=` | prior/posterior history |
| POST | `/disruptions` | `{network_id, kind: burst\|power_cut\|source_shortfall, start_min?, end_min?, pipe?, factor?}` → job (re-plan, routes, tanker tasks) |
| GET | `/disruptions?network_id=` | with re-plan results |
| GET | `/tanker-tasks?network_id=` | tasks and the deficit preview for the live plan (estimates) |
| POST | `/tanker-tasks/{id}/decision` | `{decision: approve\|reject}`. Engineer only; audited; nothing is dispatched automatically |
| GET | `/audit` | audit log |
| WS | `/ws/console?token=` | `report`, `step_completed`, `schedule_activated`, `calibration_done`, `disruption_replanned`, `job_*` |

## Demo (only when `JALSAMATA_DEMO_MODE=true`; otherwise 404)
| Method | Path | Notes |
|---|---|---|
| POST | `/demo/reset` | rebuild the synthetic ward, users and manual baseline |
| POST | `/demo/inject-reports` | `{network_id, noise 0–0.5, per_street, seed?}`. **Synthetic** reports from hidden "true" multipliers |
| POST | `/demo/clock` | `{now_min}`, the demo service clock |
| POST | `/demo/complete-due-steps?network_id=` | simulated field completion |
| POST | `/demo/cached-optimized?network_id=` | pre-computed fallback schedule |
| GET | `/demo/state` | clock and date |
