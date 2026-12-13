"""Valveman routing: convert valve events into feasible operator routes.

Uses Google OR-Tools (vehicle routing with time windows). Travel time is a
straight-line (haversine) distance times a detour factor divided by the travel
speed; service time is ``base + per_turn * turns``. All values are configurable
planning assumptions, not measured field data.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from ortools.constraint_solver import pywrapcp, routing_enums_pb2

from .config import settings


@dataclass
class Event:
    id: str
    valve: str
    time_min: float       # target time (minutes after midnight)
    action: str           # OPEN | CLOSE | SET
    turns: float
    lonlat: tuple[float, float]


def haversine_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(h))


def speed_kmh(mode: str) -> float:
    return settings.bicycle_kmh if mode == "bicycle" else settings.walk_kmh


def street_distance_m(a, b) -> float:
    return haversine_m(a, b) * settings.detour_factor


def travel_s(a, b, mode: str) -> float:
    return street_distance_m(a, b) / (speed_kmh(mode) / 3.6)


def service_s(turns: float) -> float:
    return settings.service_base_s + settings.service_per_turn_s * max(0.0, turns)


def events_from_schedule(windows, valves_meta: dict) -> list[Event]:
    """Each window yields an OPEN (or SET if partially open) and a CLOSE event."""
    out: list[Event] = []
    for i, w in enumerate(windows):
        meta = valves_meta[w.valve]
        full = meta["full_turns"]
        ll = tuple(meta["lonlat"])
        action = "OPEN" if w.turns >= full - 1e-9 else "SET"
        out.append(Event(f"{w.valve}-{i}-o", w.valve, w.open_min, action, w.turns, ll))
        out.append(Event(f"{w.valve}-{i}-c", w.valve, w.close_min, "CLOSE", w.turns, ll))
    out.sort(key=lambda e: e.time_min)
    return out


def quick_feasible(events: list[Event], n_operators: int, depot: tuple[float, float],
                   mode: str = "bicycle", tol_min: float | None = None) -> bool:
    """Greedy check used inside the optimizer loop (cheap). Assign each event in
    time order to the operator who can reach it earliest within tolerance."""
    tol = (settings.tw_tolerance_min if tol_min is None else tol_min) * 60
    ops = [(-1e9, depot)] * max(1, n_operators)  # (free_at_s, position)
    for e in sorted(events, key=lambda e: e.time_min):
        target = e.time_min * 60
        best, best_i = None, -1
        for i, (free, pos) in enumerate(ops):
            arrive = free + travel_s(pos, e.lonlat, mode) if free > -1e8 else target
            start = max(arrive, target - tol)
            if start <= target + tol and (best is None or start < best):
                best, best_i = start, i
        if best_i < 0:
            return False
        ops[best_i] = (best + service_s(e.turns), e.lonlat)
    return True


def solve_routes(events: list[Event], operators: list[dict], depot: tuple[float, float],
                 tol_min: float | None = None, time_limit_s: float = 5.0) -> dict:
    """Solve a VRPTW with OR-Tools.

    operators: [{"id": .., "name": .., "mode": "walk"|"bicycle", "shift_start_min", "shift_end_min"}]
    Returns per-operator ordered steps plus any events that could not be served
    within their windows (those are reported, never silently dropped).
    """
    tol = (settings.tw_tolerance_min if tol_min is None else tol_min) * 60
    if not events:
        return {"routes": [{"operator": op["id"], "steps": [], "distance_m": 0} for op in operators],
                "unassigned": [], "solver": "or-tools", "status": "empty"}
    n_ev = len(events)
    pts = [depot] + [e.lonlat for e in events]
    n_v = len(operators)
    mgr = pywrapcp.RoutingIndexManager(n_ev + 1, n_v, 0)
    routing = pywrapcp.RoutingModel(mgr)

    # one transit callback per operator (travel mode can differ)
    dist = [[int(street_distance_m(a, b)) for b in pts] for a in pts]
    svc = [0] + [int(service_s(e.turns)) for e in events]
    cb_idx = []
    for op in operators:
        v = speed_kmh(op.get("mode", "bicycle")) / 3.6

        def cb(i, j, v=v):
            a, b = mgr.IndexToNode(i), mgr.IndexToNode(j)
            return int(svc[a] + dist[a][b] / v)
        cb_idx.append(routing.RegisterTransitCallback(cb))
    for k in range(n_v):
        routing.SetArcCostEvaluatorOfVehicle(cb_idx[k], k)
    horizon = 24 * 3600 + 3600
    routing.AddDimensionWithVehicleTransits(cb_idx, horizon, horizon, False, "Time")
    tdim = routing.GetDimensionOrDie("Time")
    for k, op in enumerate(operators):
        s = int(op.get("shift_start_min", 0) * 60)
        e_ = int(op.get("shift_end_min", 24 * 60) * 60)
        tdim.CumulVar(routing.Start(k)).SetRange(s, e_)
        tdim.CumulVar(routing.End(k)).SetRange(s, e_)
    for i, ev in enumerate(events, start=1):
        idx = mgr.NodeToIndex(i)
        lo, hi = int(ev.time_min * 60 - tol), int(ev.time_min * 60 + tol)
        tdim.CumulVar(idx).SetRange(max(0, lo), hi)
        routing.AddDisjunction([idx], 10_000_000)  # dropping is allowed but very costly
    # events of the same window must be done in order (open before close) — implied by times.
    params = pywrapcp.DefaultRoutingSearchParameters()
    params.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
    params.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    params.time_limit.FromMilliseconds(int(time_limit_s * 1000))
    sol = routing.SolveWithParameters(params)
    if sol is None:
        return {"routes": [], "unassigned": [e.id for e in events], "solver": "or-tools",
                "status": "no_solution"}
    routes, served = [], set()
    for k, op in enumerate(operators):
        idx = routing.Start(k)
        steps, prev, total_d = [], 0, 0
        idx = sol.Value(routing.NextVar(idx))
        while not routing.IsEnd(idx):
            node = mgr.IndexToNode(idx)
            ev = events[node - 1]
            served.add(ev.id)
            t = sol.Min(tdim.CumulVar(idx))
            d = dist[prev][node]
            total_d += d
            steps.append({
                "event_id": ev.id, "valve": ev.valve, "action": ev.action, "turns": ev.turns,
                "target_min": ev.time_min, "planned_min": round(t / 60, 1),
                "travel_m": d, "travel_min": round(d / (speed_kmh(op.get("mode", "bicycle")) / 3.6) / 60, 1),
                "service_s": svc[node], "lonlat": list(ev.lonlat),
            })
            prev = node
            idx = sol.Value(routing.NextVar(idx))
        routes.append({"operator": op["id"], "steps": steps, "distance_m": total_d})
    unassigned = [e.id for e in events if e.id not in served]
    return {"routes": routes, "unassigned": unassigned, "solver": "or-tools",
            "status": "ok" if not unassigned else "partial"}
