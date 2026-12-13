"""Live MVP optimizer: physics heuristic seed + local search.

1. Simulate the baseline schedule.
2. Score each zone's disadvantage (low satisfaction, low static head margin).
3. Build staggered candidate schedules that give disadvantaged zones the
   early, high-pressure part of the supply window and throttle advantaged zones.
4. Keep only route-feasible candidates (greedy operator check).
5. Local search with the documented moves (shift start +/-5 min, extend/reduce
   duration +/-5 min, opening +/-1/4 turn) until the simulation budget or time
   limit is exhausted, or no move improves the objective.
"""
from __future__ import annotations

import random
import time
from dataclasses import dataclass, field
from typing import Callable

import numpy as np

from ..config import settings
from ..equity import objective, result_metrics
from ..hydraulics.simulator import Disruption, HydraulicModel, ValveWindow
from ..routing import events_from_schedule, quick_feasible

ProgressCb = Callable[[dict], None]


@dataclass
class OptimizeConfig:
    sim_budget: int = settings.optimizer_sim_budget
    time_limit_s: float = settings.optimizer_time_limit_s
    n_operators: int = 2
    mode: str = "bicycle"
    seed: int = 11
    now_min: int | None = None              # for re-planning: events before this are frozen
    locked_events: set[str] = field(default_factory=set)  # "valve:open"/"valve:close" already done
    window: tuple[int, int] | None = None   # override source window
    min_duration: int = 30


def manual_baseline(model: HydraulicModel) -> list[ValveWindow]:
    """Typical manual practice: the valveman opens valves fully in route order
    from the source, 10 minutes apart, and closes each after three hours."""
    w0, w1 = model.window
    zones = list(model.meta["zones"].keys())
    out = []
    for i, z in enumerate(zones):
        v = model.meta["zones"][z]["valve"]
        start = w0 + 10 * i
        out.append(ValveWindow(v, start, min(w1, start + 180), float(model.valves[v]["full_turns"])))
    return out


class Optimizer:
    def __init__(self, model: HydraulicModel, multipliers: dict[str, float] | None = None,
                 disruptions: list[Disruption] | None = None, cfg: OptimizeConfig | None = None,
                 progress: ProgressCb | None = None):
        self.m = model
        self.mult = multipliers or {}
        self.disr = disruptions or []
        self.cfg = cfg or OptimizeConfig()
        self.progress = progress or (lambda _: None)
        self.rng = random.Random(self.cfg.seed)
        self.window = self.cfg.window or model.window
        self.n_sims = 0
        self.t0 = time.perf_counter()
        self.history: list[dict] = []
        self.depot = tuple(model.meta["depot"]["lonlat"])

    # ---------------------------------------------------------------- scoring
    def evaluate(self, sched: list[ValveWindow]) -> tuple[float, object]:
        res = self.m.simulate(sched, self.mult, self.disr)
        self.n_sims += 1
        return objective(res.satisfaction, res.weights), res

    def feasible(self, sched: list[ValveWindow]) -> bool:
        w0, w1 = self.window
        now = self.cfg.now_min
        for w in sched:
            full = self.m.valves[w.valve]["full_turns"]
            if not (0 < w.turns <= full):
                return False
            if w.close_min - w.open_min < self.cfg.min_duration:
                return False
            if not self._locked(w, "open") and (w.open_min < w0 or (now is not None and w.open_min < now)):
                return False
            if not self._locked(w, "close") and (w.close_min > w1 or (now is not None and w.close_min < now)):
                return False
        evs = [e for e in events_from_schedule(sched, self.m.valves)
               if not (now is not None and e.time_min < now)]
        return quick_feasible(evs, self.cfg.n_operators, self.depot, self.cfg.mode)

    def _locked(self, w: ValveWindow, which: str) -> bool:
        return f"{w.valve}:{which}" in self.cfg.locked_events

    def _budget_left(self) -> bool:
        return (self.n_sims < self.cfg.sim_budget
                and time.perf_counter() - self.t0 < self.cfg.time_limit_s)

    # ---------------------------------------------------------------- seeding
    def zone_disadvantage(self, base_res) -> dict[str, float]:
        zs = base_res.zone_satisfaction()
        head = max(r.base_head for _, r in self.m.wn.reservoirs())
        margins = {}
        for z, info in self.m.meta["zones"].items():
            elev = np.mean([self.m.wn.get_node(n).elevation for n in info["nodes"]])
            margins[z] = head - elev
        mmax, mmin = max(margins.values()), min(margins.values())
        span = max(1e-6, mmax - mmin)
        # 70% observed deficit, 30% static head disadvantage
        return {z: 0.7 * (1 - zs.get(z, 0)) + 0.3 * (mmax - margins[z]) / span for z in margins}

    def seed_candidates(self, disadv: dict[str, float], base: list[ValveWindow]) -> list[list[ValveWindow]]:
        w0, w1 = self.window
        if self.cfg.now_min is not None:
            w0 = max(w0, self._round5(self.cfg.now_min))
        L = w1 - w0
        order = sorted(disadv, key=lambda z: -disadv[z])
        n = len(order)
        base_by_valve = {w.valve: w for w in base}
        cands = []
        for dur_frac in (0.35, 0.45, 0.55):
            for throttle in (0.0, 0.25, 0.5):
                dur = max(self.cfg.min_duration, self._round5(L * dur_frac))
                step = (L - dur) / max(1, n - 1)
                sched = []
                for rank, z in enumerate(order):
                    v = self.m.meta["zones"][z]["valve"]
                    full = self.m.valves[v]["full_turns"]
                    # advantaged zones (late rank) are throttled by up to `throttle`
                    frac = 1.0 - throttle * rank / max(1, n - 1)
                    turns = max(0.25, round(full * frac * 4) / 4)
                    start = self._round5(w0 + rank * step)
                    bw = base_by_valve.get(v)
                    if bw is not None and self._locked(bw, "open"):
                        start, turns = bw.open_min, bw.turns
                    end = min(w1, start + dur)
                    if bw is not None and self._locked(bw, "close"):
                        end = bw.close_min
                    sched.append(ValveWindow(v, start, end, turns))
                cands.append(sched)
        return cands

    @staticmethod
    def _round5(x: float) -> int:
        return int(round(x / 5.0) * 5)

    # ------------------------------------------------------------ local search
    def neighbours(self, sched: list[ValveWindow]):
        mv, mt = settings.move_minutes, settings.move_turns
        moves = []
        for i, w in enumerate(sched):
            if not self._locked(w, "open"):
                moves += [(i, "shift", +mv), (i, "shift", -mv), (i, "turns", +mt), (i, "turns", -mt)]
            if not self._locked(w, "close"):
                moves += [(i, "dur", +mv), (i, "dur", -mv)]
        self.rng.shuffle(moves)
        for i, kind, d in moves:
            new = [ValveWindow(w.valve, w.open_min, w.close_min, w.turns) for w in sched]
            w = new[i]
            if kind == "shift":
                w.open_min += d
                if not self._locked(w, "close"):
                    w.close_min += d
            elif kind == "dur":
                w.close_min += d
            else:
                w.turns = round(w.turns + d, 2)
            yield (w.valve, kind, d), new

    def run(self, base: list[ValveWindow]) -> dict:
        base_f, base_res = self.evaluate(base)
        self._log("baseline", base_f, base_res)
        disadv = self.zone_disadvantage(base_res)
        best, best_f, best_res = base, base_f, base_res
        base_ok = self.feasible(base)
        if not base_ok:
            best_f = -1e9  # an infeasible baseline cannot be returned as the answer
        for cand in self.seed_candidates(disadv, base):
            if not self._budget_left():
                break
            if not self.feasible(cand):
                continue
            f, res = self.evaluate(cand)
            if f > best_f:
                best, best_f, best_res = cand, f, res
        self._log("seeded", best_f, best_res)
        improved, converged = True, False
        while improved and self._budget_left():
            improved = False
            exhausted = False
            for move, cand in self.neighbours(best):
                if not self._budget_left():
                    exhausted = True
                    break
                if not self.feasible(cand):
                    continue
                f, res = self.evaluate(cand)
                if f > best_f + 1e-6:
                    best, best_f, best_res = cand, f, res
                    improved = True
                    self._log(f"move {move}", best_f, best_res)
                    break
            if not improved and not exhausted:
                converged = True  # a full neighbourhood pass found no improvement
        return {
            "schedule": [w.as_dict() for w in best],
            "objective": round(best_f, 5),
            "metrics": result_metrics(best_res),
            "baseline_metrics": result_metrics(base_res),
            "zone_disadvantage": {z: round(v, 3) for z, v in disadv.items()},
            "n_simulations": self.n_sims,
            "elapsed_s": round(time.perf_counter() - self.t0, 2),
            "converged": converged,
            "history": self.history,
            "method": "physics-heuristic+local-search",
        }

    def _log(self, label: str, f: float, res) -> None:
        mt = result_metrics(res)
        entry = {"label": label, "objective": round(f, 5), "sims": self.n_sims,
                 "elapsed_s": round(time.perf_counter() - self.t0, 2),
                 "jain_w": mt["jain_w"], "mean_s": mt["mean_s"], "min_s": mt["min_s"]}
        self.history.append(entry)
        self.progress(entry)
