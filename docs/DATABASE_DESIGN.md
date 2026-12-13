# Database design

SQLModel tables (`backend/jalsamata/models.py`). SQLite with WAL and foreign keys for the demo; the schema is portable to PostgreSQL. PostGIS is a future option: coordinates are stored as plain lon/lat columns today.

| Table | Key fields | Constraints / indexes |
|---|---|---|
| `user` | username, password_hash (bcrypt), role, valveman_id | unique username |
| `network` | name, inp_path, zones_path, synthetic | |
| `zone` | network_id, code, name, valve_code, **demand_multiplier**, multiplier_sd | unique (network_id, code) |
| `node` | network_id, code, zone_code, street_code, street_name, population, required_l, elevation, lon, lat | unique (network_id, code); unique street_code |
| `valve` | network_id, code, zone_code, full_turns, landmark, lon, lat | unique (network_id, code) |
| `valveman` | network_id, name, mode (walk/bicycle), shift_start_min, shift_end_min | |
| `schedule` | network_id, service_date, kind (manual/optimized/replanned), status (draft/active/superseded), parent_id, method, windows (JSON), metrics (JSON), detail (JSON) | index (network, date, status) |
| `scheduleevent` | schedule_id, event_key (`V_A:open`), valve_code, action, turns, target_min, status, reason, completed_at, completed_min | unique (schedule_id, event_key) |
| `route` | schedule_id, valveman_id, version, distance_m, changes (JSON) | |
| `routestep` | route_id, event_id, seq, planned_min, travel_m, travel_min, status, reason, client_op_id | index client_op_id (idempotent sync) |
| `reporter` | device_hash, phone_hash (HMAC), alpha, beta, synthetic | unique device_hash; unique phone_hash |
| `report` | reporter_id, network_id, street_code, node_code, zone_code, service_date, category, tap_time_min, submitted_min, channel, status, weight, reasons (JSON), synthetic | **unique (reporter_id, street_code, service_date)** — duplicate prevention |
| `calibrationrun` | network_id, service_date, schedule_id, status, prior, posterior, result (JSON), applied | |
| `disruption` | network_id, service_date, kind, start_min, end_min, pipe, factor, status, schedule_id, result (JSON) | |
| `tankertask` | disruption_id, zone_code, deficit_l, loads, drop_node, drop_street, lon, lat, affected_population, status (recommended/approved/rejected), decided_by, decided_at | |
| `job` | id (uuid), kind, status, progress, result, error | |
| `auditlog` | ts, actor, action, detail | index ts, action |
| `appstate` | key, value (JSON) | demo clock and date |

## Lifecycle notes
- **Activating a schedule** supersedes the previous active one for that date. Events that were already done or cant_do are copied unchanged (frozen). New routes get version + 1 and a change list.
- **Raw identifiers are never stored.** `device_token` and phone numbers are HMAC-hashed with `JALSAMATA_IDENTITY_SALT`.
- **Migrations:** none yet (`create_all`). Add Alembic before the first production schema change.
