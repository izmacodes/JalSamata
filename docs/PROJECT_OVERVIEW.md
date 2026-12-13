# Project overview

## Problem
In many Indian towns, piped water arrives for only a few hours a day. Valvemen open zone valves by hand, usually in the order they walk past them. Streets near the source and on low ground fill first. Tail-end and elevated streets see low pressure or nothing, so households queue for tankers or store water unsafely.

## What JalSamata does
1. **Simulates** the ward: EPANET 2.2 with pressure-dependent demand, via WNTR.
2. **Measures** equity: population-weighted Jain index, mean and minimum satisfaction, dry streets.
3. **Schedules** valves: a staggered opening plan that gives disadvantaged zones their share of pressure.
4. **Routes** valvemen: OR-Tools turns the plan into a time-windowed route per operator.
5. **Listens** to residents: no-app, 3-tap reports. Each report is weighted by plausibility and reporter reputation.
6. **Calibrates** demand: an Ensemble Kalman Filter updates each zone's demand multiplier from the reports.
7. **Re-plans** after disruptions (burst, power cut, source shortfall) without touching completed field work.
8. **Estimates** tanker needs for zones still below a lifeline level. An engineer approves each dispatch.

## Scope boundaries
- **In:** decision support, simulation, planning, field coordination, resident feedback.
- **Out:** valve actuation, SCADA, automatic tanker dispatch, billing, real telephony/WhatsApp integration (the webhooks are simulated), pipe-roughness calibration (future/offline).

## Origin and evidence
This repository was built from an empty directory using the "JalSamata master prompt" (HACKSPARK 2026) as the specification. The referenced specification PDF was **not available** in the workspace, so every parameter here comes from the prompt text or is a documented assumption. The demo ward is **synthetic**; there is no claim of municipal deployment, field validation or regulatory approval.

## Demo walkthrough (≈5 min)
1. `/engineer` → sign in → the KPIs show the manual baseline (J_w ≈ 0.74; zone G at 14%).
2. **Optimize** → draft (J_w ≈ 0.90, min zone ≈ 59%) → **Activate**. Routes go to valvemen (open `/valveman` as `vm1` on a phone).
3. Scrub the time slider / **Play day** to watch zones fill.
4. Open `/r/g5` on a phone and report. The report appears in the console in under a second.
5. Set the demo clock to 12:00 → Reports tab → **Inject** synthetic reports (try 10% / 30% noise) → Calibration tab → **Run calibration**. Multipliers move (C, E, H rise towards their hidden values). Then re-optimize.
6. Set the clock to 07:00 → Field tab → mark due steps done → Disruption tab → burst on `PT_T5`. The re-plan happens in seconds, valvemen get a "plan changed" notice, and the Tankers tab shows estimated loads to approve.
7. **Reset demo** in the top bar.
