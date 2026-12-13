"""Offline benchmark optimizers sharing the live harness (same simulator, same
objective F(x), same route-feasibility check, same simulation budget).

* Bayesian optimization: Gaussian-process surrogate (RBF kernel, length-scale by
  marginal likelihood over a grid) + expected improvement, maximised over random
  and best-neighbourhood candidates. Benchmark only.
* NSGA-II: multi-objective (maximise J_w and weighted mean S) with SBX crossover
  and polynomial mutation. The member with the best scalar F(x) is reported for
  comparison; the whole Pareto front is returned. Offline comparison only.

Decision vector per zone valve: (start, duration, opening fraction) in [0,1]^3,
decoded onto the 5-minute / quarter-turn grid inside the source window.
"""
from __future__ import annotations

import time

import numpy as np

from ..equity import objective, weighted_jain, weighted_mean
from ..hydraulics.simulator import HydraulicModel, ValveWindow
from .heuristic import OptimizeConfig, Optimizer

INFEASIBLE = -2.0


class Harness:
    def __init__(self, model: HydraulicModel, n_operators: int = 2, budget: int = 160,
                 multipliers: dict | None = None, disruptions: list | None = None):
        self.m = model
        self.mult = multipliers or {}
        self.disr = disruptions or []
        self.valves = [model.meta["zones"][z]["valve"] for z in model.meta["zones"]]
        self.dim = 3 * len(self.valves)
        self.opt = Optimizer(model, cfg=OptimizeConfig(n_operators=n_operators))  # for feasible()
        self.budget = budget
        self.n = 0
        self.trace: list[float] = []
        self.best = (-np.inf, None, None)

    def decode(self, x: np.ndarray) -> list[ValveWindow]:
        w0, w1 = self.m.window
        L = w1 - w0
        out = []
        for i, v in enumerate(self.valves):
            s, d, f = np.clip(x[3 * i:3 * i + 3], 0, 1)
            full = self.m.valves[v]["full_turns"]
            dur = 30 + d * (L - 30)
            start = w0 + s * (L - dur)
            a = int(round(start / 5) * 5)
            b = int(min(w1, round((start + dur) / 5) * 5))
            out.append(ValveWindow(v, a, max(b, a + 30), max(0.25, round(full * (0.25 + 0.75 * f) * 4) / 4)))
        return out

    def evaluate(self, x: np.ndarray) -> tuple[float, float, float]:
        """Returns (F, J_w, mean S). Infeasible schedules cost a simulation slot but are not simulated."""
        sched = self.decode(x)
        self.n += 1
        if not self.opt.feasible(sched):
            self._log(INFEASIBLE)
            return INFEASIBLE, 0.0, 0.0
        res = self.m.simulate(sched, self.mult, self.disr)
        f = objective(res.satisfaction, res.weights)
        if f > self.best[0]:
            self.best = (f, sched, res)
        self._log(f)
        return f, weighted_jain(res.satisfaction, res.weights), weighted_mean(res.satisfaction, res.weights)

    def _log(self, f):
        self.trace.append(max(f, self.trace[-1]) if self.trace else f)


# ------------------------------------------------------------------ Bayesian optimization
def _rbf(a, b, ls):
    d = ((a[:, None, :] - b[None, :, :]) ** 2).sum(-1)
    return np.exp(-0.5 * d / ls ** 2)


def bayesian_optimization(h: Harness, seed: int = 0, n_init: int = 16) -> dict:
    rng = np.random.default_rng(seed)
    X, Y = [], []
    for _ in range(n_init):
        x = rng.random(h.dim)
        X.append(x); Y.append(h.evaluate(x)[0])
    while h.n < h.budget:
        Xa, Ya = np.array(X), np.array(Y)
        mu_y, sd_y = Ya.mean(), Ya.std() + 1e-9
        yn = (Ya - mu_y) / sd_y
        best_ll, best = -np.inf, None
        for ls in (0.2, 0.35, 0.5, 0.8, 1.2):
            K = _rbf(Xa, Xa, ls) + 1e-4 * np.eye(len(Xa))
            try:
                Lc = np.linalg.cholesky(K)
            except np.linalg.LinAlgError:
                continue
            alpha = np.linalg.solve(Lc.T, np.linalg.solve(Lc, yn))
            ll = -0.5 * yn @ alpha - np.log(np.diag(Lc)).sum()
            if ll > best_ll:
                best_ll, best = ll, (ls, Lc, alpha)
        ls, Lc, alpha = best
        xb = Xa[np.argmax(Ya)]
        cand = np.vstack([rng.random((2000, h.dim)),
                          np.clip(xb + rng.normal(0, 0.05, (1000, h.dim)), 0, 1)])
        Ks = _rbf(cand, Xa, ls)
        mu = Ks @ alpha
        v = np.linalg.solve(Lc, Ks.T)
        sd = np.sqrt(np.maximum(1e-12, 1 - (v ** 2).sum(0)))
        from scipy.stats import norm
        z = (mu - yn.max()) / sd
        ei = (mu - yn.max()) * norm.cdf(z) + sd * norm.pdf(z)
        x = cand[int(np.argmax(ei))]
        X.append(x); Y.append(h.evaluate(x)[0])
    return {"method": "bayesian-optimization (GP-EI)"}


# ------------------------------------------------------------------ NSGA-II
def _nondominated_sort(F):
    n = len(F)
    S = [[] for _ in range(n)]
    cnt = np.zeros(n, int)
    fronts = [[]]
    for p in range(n):
        for q in range(n):
            if np.all(F[p] >= F[q]) and np.any(F[p] > F[q]):
                S[p].append(q)
            elif np.all(F[q] >= F[p]) and np.any(F[q] > F[p]):
                cnt[p] += 1
        if cnt[p] == 0:
            fronts[0].append(p)
    i = 0
    while fronts[i]:
        nxt = []
        for p in fronts[i]:
            for q in S[p]:
                cnt[q] -= 1
                if cnt[q] == 0:
                    nxt.append(q)
        i += 1
        fronts.append(nxt)
    return fronts[:-1]


def _crowding(F, idx):
    d = np.zeros(len(idx))
    for k in range(F.shape[1]):
        o = np.argsort(F[idx, k])
        d[o[0]] = d[o[-1]] = np.inf
        span = F[idx[o[-1]], k] - F[idx[o[0]], k] or 1.0
        for j in range(1, len(idx) - 1):
            d[o[j]] += (F[idx[o[j + 1]], k] - F[idx[o[j - 1]], k]) / span
    return d


def nsga2(h: Harness, seed: int = 0, pop: int = 20) -> dict:
    rng = np.random.default_rng(seed)
    P = rng.random((pop, h.dim))
    evals = [h.evaluate(x) for x in P]
    Fo = np.array([[e[1], e[2]] if e[0] > INFEASIBLE else [-1, -1] for e in evals])
    while h.n + pop <= h.budget:
        # binary tournament on rank (approximated by objective sum) + SBX + polynomial mutation
        children = []
        for _ in range(pop // 2):
            a, b = rng.integers(0, pop, 2), rng.integers(0, pop, 2)
            p1 = P[a[0] if Fo[a[0]].sum() > Fo[a[1]].sum() else a[1]]
            p2 = P[b[0] if Fo[b[0]].sum() > Fo[b[1]].sum() else b[1]]
            u = rng.random(h.dim)
            beta = np.where(u <= 0.5, (2 * u) ** (1 / 16), (1 / (2 * (1 - u))) ** (1 / 16))
            c1 = np.clip(0.5 * ((1 + beta) * p1 + (1 - beta) * p2), 0, 1)
            c2 = np.clip(0.5 * ((1 - beta) * p1 + (1 + beta) * p2), 0, 1)
            for c in (c1, c2):
                m = rng.random(h.dim) < 1.0 / h.dim * 3
                c[m] = np.clip(c[m] + rng.normal(0, 0.1, m.sum()), 0, 1)
                children.append(c)
        C = np.array(children)
        ce = [h.evaluate(x) for x in C]
        Fc = np.array([[e[1], e[2]] if e[0] > INFEASIBLE else [-1, -1] for e in ce])
        R, FR = np.vstack([P, C]), np.vstack([Fo, Fc])
        keep: list[int] = []
        for fr in _nondominated_sort(FR):
            if len(keep) + len(fr) <= pop:
                keep += fr
            else:
                cd = _crowding(FR, np.array(fr))
                keep += [fr[i] for i in np.argsort(-cd)[:pop - len(keep)]]
                break
        P, Fo = R[keep], FR[keep]
    front = _nondominated_sort(Fo)[0]
    return {"method": "nsga-ii (J_w, mean S)",
            "pareto_front": [{"jain_w": round(float(Fo[i, 0]), 4), "mean_s": round(float(Fo[i, 1]), 4)} for i in front]}


def run_heuristic(model: HydraulicModel, budget: int, seed: int) -> dict:
    from .heuristic import manual_baseline
    t0 = time.perf_counter()
    out = Optimizer(model, cfg=OptimizeConfig(sim_budget=budget, time_limit_s=1e9, seed=seed)).run(manual_baseline(model))
    return {"method": "physics-heuristic+local-search", "objective": out["objective"], "metrics": out["metrics"],
            "sims": out["n_simulations"], "elapsed_s": round(time.perf_counter() - t0, 2),
            "trace": [hh["objective"] for hh in out["history"]]}
