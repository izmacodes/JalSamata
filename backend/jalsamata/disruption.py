"""Disruption handling (burst, power cut, source shortfall) and tanker deficits.

Re-planning:
  1. freeze completed valve events (never modified);
  2. apply the disruption to the hydraulic model;
  3. simulate the remaining supply horizon;
  4. re-optimize only the not-yet-executed events;
  5. recompute operator routes for the remaining events;
  6. compute remaining zone deficits and tanker recommendations.

Tanker deficit (lifeline satisfaction S* = 0.6):
  D_z = sum_{i in z} R_i * max(0, S* - S_i),     L_z = ceil(D_z / C_tanker)
These are simulation-derived ESTIMATES; dispatch always needs engineer approval.
"""
from __future__ import annotations

import math
import time

import numpy as np

from .config import settings
from .equity import result_metrics
from .hydraulics.simulator import Disruption, HydraulicModel, ValveWindow
from .optimizer.heuristic import OptimizeConfig, Optimizer


def tanker_plan(res, meta: dict, lifeline: float | None = None, capacity_l: float | None = None) -> list[dict]:
    s_star = settings.lifeline_s if lifeline is None else lifeline
    cap = settings.tanker_capacity_l if capacity_l is None else capacity_l
    out = []
    by_zone: dict[str, list[int]] = {}
    for i, z in enumerate(res.zone_of):
        by_zone.setdefault(z, []).append(i)
    for z, ix in sorted(by_zone.items()):
        short = np.maximum(0.0, s_star - res.satisfaction[ix]) * res.required_l[ix]
        d = float(short.sum())
        if d <= 1.0:
            continue
        # drop point: the street with the largest individual shortfall
        k = ix[int(np.argmax(short))]
        nid = res.node_ids[k]
        out.append({
            "zone": z, "zone_name": meta["zones"][z]["name"],
            "deficit_l": round(d, 0), "loads": int(math.ceil(d / cap)), "tanker_capacity_l": cap,
            "drop_node": nid, "drop_street": meta["nodes"][nid]["street_name"],
            "drop_lonlat": None, "lifeline_s": s_star,
            "affected_population": int(sum(res.weights[i] for i in ix if res.satisfaction[i] < s_star)),
            "estimate": True,
        })
    return out


def replan(model: HydraulicModel, schedule: list[ValveWindow], completed: set[str],
           disruption: Disruption, multipliers: dict[str, float] | None = None,
           prior_disruptions: list[Disruption] | None = None, n_operators: int = 2,
           sim_budget: int = 80, progress=None) -> dict:
    """completed: set of "VALVE:open"/"VALVE:close" already executed in the field."""
    t0 = time.perf_counter()
    now = disruption.start_min
    disr = list(prior_disruptions or []) + [disruption]
    before = model.simulate(schedule, multipliers, prior_disruptions)
    unrepaired = model.simulate(schedule, multipliers, disr)
    # events whose target time has passed are treated as executed even if not
    # confirmed: we never re-time something that should already have happened
    locked = set(completed)
    for w in schedule:
        if w.open_min <= now:
            locked.add(f"{w.valve}:open")
        if w.close_min <= now:
            locked.add(f"{w.valve}:close")
    cfg = OptimizeConfig(sim_budget=sim_budget, time_limit_s=25.0, n_operators=n_operators,
                         now_min=now, locked_events=locked)
    opt = Optimizer(model, multipliers, disr, cfg, progress)
    result = opt.run(schedule)
    new_sched = [ValveWindow.from_dict(d) for d in result["schedule"]]
    # sanity: frozen events must be identical
    old = {w.valve: w for w in schedule}
    for w in new_sched:
        o = old[w.valve]
        if f"{w.valve}:open" in locked:
            assert (w.open_min, w.turns) == (o.open_min, o.turns), "frozen open event modified"
        if f"{w.valve}:close" in locked:
            assert w.close_min == o.close_min, "frozen close event modified"
    after = model.simulate(new_sched, multipliers, disr)
    tankers = tanker_plan(after, model.meta)
    for t in tankers:
        t["drop_lonlat"] = _node_lonlat(model, t["drop_node"])
    changed = []
    for w in new_sched:
        o = old[w.valve]
        if (w.open_min, w.close_min, w.turns) != (o.open_min, o.close_min, o.turns):
            changed.append({"valve": w.valve, "before": o.as_dict(), "after": w.as_dict()})
    return {
        "now_min": now,
        "schedule": result["schedule"],
        "changed_windows": changed,
        "locked_events": sorted(locked),
        "metrics_before_disruption": result_metrics(before),
        "metrics_disrupted_unchanged_plan": result_metrics(unrepaired),
        "metrics_replanned": result_metrics(after),
        "tankers": tankers,
        "n_simulations": result["n_simulations"] + 3,
        "elapsed_s": round(time.perf_counter() - t0, 2),
    }


def _node_lonlat(model: HydraulicModel, nid: str):
    c = model.wn.get_node(nid).coordinates
    return [round(c[0], 6), round(c[1], 6)]
