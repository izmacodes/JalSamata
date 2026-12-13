# Algorithm design

All engines share one hydraulic simulation and scoring harness (`HydraulicModel.simulate` + `equity.objective`). Every number below is a **configurable assumption** (`backend/jalsamata/config.py`, env prefix `JALSAMATA_`), not a field measurement.

## 1. Hydraulic simulator — `hydraulics/simulator.py`

- **Engine:** WNTR 1.5 driving EPANET 2.2 (`EpanetSimulator`) in **pressure-driven analysis** (PDA). Required pressure is 10 m, minimum 0.5 m, exponent 0.5. Hydraulic and report step 5 min, 24 h horizon.
- **Inputs:** an EPANET `.inp` plus a zone-assignment JSON (`nodes`, `zones`, `valves`, `source`, `depot`). Inputs are validated: unknown nodes/valves, a missing source or no reservoir raises `NetworkError` (HTTP 422).
- **Valves:** zone valves are TCVs. The opening fraction f = turns / full turns maps to a minor-loss coefficient K = 0.2 · f^−3.4. This is an approximate gate-valve characteristic (K≈0.2 open, ≈5.6 half, ≈24 quarter).
- **"Closed" representation:** EPANET's CLOSED status isolates sub-networks, and its PDA solver then reports spurious demand. Measured: 40 ML "delivered" from a 2.7 ML source. Closed is therefore modelled as a TCV with K = 10⁹, and the source FCV at 10⁻⁷ m³/s. A burst pipe gets an isolation TCV inserted in series (cached network variant).
- **PDD residue:** demand at nodes with p ≤ p_min + 0.05 m is set to zero. This matches the PDD definition and removes a ~10⁻⁵ regularisation residue.
- **Source:** an FCV (capacity 125 L/s) open only during the supply window (05:00–11:00). A power cut closes it for an interval; a source shortfall scales its setting.
- **Outputs:** delivered volume V_i, requirement R_i = population × 135 lpcd × zone multiplier, S_i, a cumulative S_i(t) time series (time scrubber), and pressures.
- **Mass-balance test:** delivered ≤ source capacity × window (verified).

## 2. Equity engine — `equity.py`

```
S_i  = min(1, V_i / R_i)
J_w  = (Σ w_i S_i)² / ((Σ w_i)(Σ w_i S_i²))          w_i = population
S̄_w  = Σ w_i S_i / Σ w_i
F(x) = J_w · S̄_w − μ · max(0, τ − min_i S_i)          τ = 0.5, μ = 2
```

Dry node: S_i < 0.1. Independent unit tests check a hand-computed example and the Jain bounds (1/n ≤ J ≤ 1, J = 1 for equal S).

## 3. Live optimizer — `optimizer/heuristic.py`

1. Simulate the baseline (manual: valves opened fully in route order, 10 min apart, 3 h each).
2. Zone disadvantage = 0.7 · (1 − S_z) + 0.3 · normalised static-head deficit.
3. Seeds: 9 staggered schedules. Zones are ordered by disadvantage; durations are 35/45/55% of the window; advantaged zones are throttled by 0/25/50%.
4. Every candidate must pass the constraints: open/close inside the source window, ≥ 30 min duration, 0 < turns ≤ full, and greedy route feasibility for the available operators.
5. Local search, first-improvement over the documented moves: shift ±5 min, duration ±5 min, opening ±¼ turn.
6. Stop on the simulation budget (default 160), the time limit (50 s), or a full pass with no improvement (`converged`).

Re-planning passes `now_min` and `locked_events`. Moves never touch completed or past events, and this is asserted after every re-plan.

## 4. Benchmarks — `optimizer/benchmarks.py`

Both benchmark methods use the same harness, budget and feasibility check. Decision vector: (start, duration, opening) per zone in [0,1]³, decoded onto the 5-min / ¼-turn grid.

- **Bayesian optimization:** GP with an RBF kernel (length-scale chosen by marginal likelihood) and expected improvement, maximised over 3000 random and best-neighbourhood candidates. 16 initial random points.
- **NSGA-II:** maximise (J_w, S̄_w). SBX crossover, polynomial mutation, non-dominated sorting and crowding distance. Population 20. Returns the Pareto front; the best-F member is compared.

**Result (synthetic ward, 160 simulations, 3 seeds).** BO scored F = 0.552 ± 0.042, the heuristic 0.221 ± 0.014 and NSGA-II 0.139 ± 0.023. BO is therefore exposed as an **opt-in** method (`method: "bayesian"`); the heuristic stays the default as specified. See `docs/TEST_PLAN.md`.

## 5. Routing — `routing.py`

- OR-Tools VRP with time windows. Each event's window is target ± 10 min.
- Service time = 30 s + 15 s × turns. Travel = haversine × 1.3 detour ÷ speed (walk 4.5 km/h, bicycle 12 km/h, set per operator).
- Shift windows per operator. Guided local search, 2 s limit.
- Events that cannot be served are **reported** as `unassigned` (a disjunction with a large penalty), never silently dropped.
- `quick_feasible` is the greedy check the optimizer uses for every candidate.

## 6. Resident-report trust — `trust.py`

- **Values:** no water 0, low pressure 0.5, water came 1.
- **Identity:** HMAC-SHA256 of the device token or phone number (normalised to the last 10 digits); raw values are never stored. One report per reporter, street and day (DB unique constraint); duplicates return `duplicate: true` and are counted once.
- **Hydraulic plausibility.** "Water came" or "low pressure" from a zone whose valve never opened, or reported before it opened, is **rejected**. A tap time outside every open window (±15 min) is **discounted** (×0.3).
- **Neighbour consistency:** opposite-extreme disagreement with the zone's weighted median is discounted (×0.5).
- **Reporter weight:** reputation Beta(α, β), prior (2, 2), trust t = α/(α+β). Weight = min(3, 0.5 · (t/(1−t))²), so a newcomer gets 0.5 and influence is bounded.
- **Zone observation:** trust-weighted mean. n_eff = (Σw)²/Σw². Quorum n_eff ≥ 3. Variance = max(spread, 0.3²)/n_eff + 0.05².
- **Reputation update after calibration:** α += 1 if |y − ȳ_z| ≤ 0.25; β += 1 if ≥ 0.5.

## 7. EnKF calibration — `calibration.py`

- **State:** zone demand multipliers in [0.5, 2.0]. **Observation:** the zone report mean. **Operator h(x):** simulated zone S.
- 40 members, log-normal prior around the current estimate. The spread carries over from the previous posterior, with a floor of 0.08.
- Stochastic EnKF with perturbed observations, inflation 1.05, innovation clipping at 1.5·√diag(HPHᵀ+R), and covariance localisation (cross-zone gain × 0.2). Each run moves a multiplier by at most ±0.2.
- Pipe-roughness calibration is **not** in the live MVP (future/offline).

**Synthetic observation model** (validation only): E[report] = S, with a fraction of devices reporting uniformly random categories.

## 8. Disruption and tanker — `disruption.py`

Re-planning:

1. Freeze completed events and any event whose target time has passed.
2. Apply the disruption to the model.
3. Re-optimize the remaining events with an 80-simulation budget.
4. Re-solve routes and notify valvemen with a per-step diff.

Tanker deficit, with lifeline S\* = 0.6:

```
D_z = Σ_{i∈z} R_i · max(0, S* − S_i)
L_z = ⌈D_z / 10 000 L⌉
```

The drop point is the street with the largest shortfall. All values are labelled simulation estimates. Dispatch is a recorded engineer decision; nothing is sent automatically.

## 9. Real-location network inference (`realdata/build.py`)
This builds a hydraulically plausible network from real public geodata when no utility pipe GIS is available. Full sources and assumptions are in [REAL_DATA.md](REAL_DATA.md).

1. **Street graph.** Take drivable OSM ways inside the bbox and keep the largest connected component. Contract chains of degree-2 nodes, keeping the polylines. Merge junctions joined by edges shorter than 30 m (at their centroid), then contract again.
2. **Elevation.** Each junction gets the cached SRTM 30 m value at its coordinate. The build fails loudly if one is missing, and never invents a value.
3. **ESR.** Placed at the highest junction (or a configured hint); head = ground + staging (18 m).
4. **Zones.** k seeds by farthest-point sampling, then an additively weighted graph-Voronoi partition: each junction goes to the zone minimising offset_i + shortest-path distance.
   - Offsets are raised for overloaded zones until every zone's street frontage is within ±20% of the mean.
   - Additive offsets keep every cell connected, because a shortest path to a seed stays inside its cell.
   - Streets crossing a boundary are dropped and assumed to hold closed boundary valves.
   - Zones are lettered by street distance of their inlet (the zone junction nearest the ESR).
5. **Population.** P_total = Σ cells WorldPop_c × overlap(c, bbox). Junction i receives P_total × w_i / Σw, where w_i = frontage_i × density(cell of i) and frontage = half the incident street length.
6. **Distribution mains.** For each zone, build the shortest-path tree from the inlet; downstream design flow Q = Σ R_i / (2 h).
   - Tree pipe: d = smallest commercial size ≥ √(4Q / (π · 1.5 m/s)), minimum 80 mm.
   - Loop-closing streets: 80 mm.
7. **Trunk.** Take the union of shortest street paths from the ESR to each zone inlet, as separate trunk junctions and pipes. Each segment is sized for 1.0 m/s at its share of source capacity, minimum 150 mm.
   - The zone TCV sits between the trunk node and the zone inlet; the source FCV sits between `S0` and the trunk root.
8. **Source capacity.** = supply ratio (1.02) × daily requirement / window length.

The build is deterministic: sorted iteration and no randomness. It runs offline from `realdata/sources/<area>/`, and tests block sockets to prove it.
