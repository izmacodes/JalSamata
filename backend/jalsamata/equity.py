"""Water equity engine.

S_i   = min(1, V_i / R_i)
J_w   = (sum w_i S_i)^2 / ((sum w_i) (sum w_i S_i^2))     population-weighted Jain index
S_w   = sum w_i S_i / sum w_i                              weighted mean satisfaction
F(x)  = J_w * S_w - mu * max(0, tau - min_i S_i)           scalar objective
"""
from __future__ import annotations

import numpy as np

from .config import settings

DRY_THRESHOLD = 0.1  # S_i below this is reported as a "dry node"


def satisfaction(delivered, required) -> np.ndarray:
    delivered = np.asarray(delivered, float)
    required = np.asarray(required, float)
    if np.any(required <= 0):
        raise ValueError("required volume must be positive")
    return np.minimum(1.0, np.maximum(delivered, 0.0) / required)


def weighted_jain(s, w) -> float:
    s = np.asarray(s, float)
    w = np.asarray(w, float)
    num = float(w @ s) ** 2
    den = float(w.sum()) * float(w @ (s ** 2))
    if den == 0.0:
        return 1.0 if num == 0.0 else 0.0  # everyone equally dry is "fair" but useless
    return num / den


def weighted_mean(s, w) -> float:
    s = np.asarray(s, float)
    w = np.asarray(w, float)
    return float(w @ s) / float(w.sum())


def objective(s, w, tau: float | None = None, mu: float | None = None) -> float:
    tau = settings.tau if tau is None else tau
    mu = settings.mu if mu is None else mu
    s = np.asarray(s, float)
    return weighted_jain(s, w) * weighted_mean(s, w) - mu * max(0.0, tau - float(s.min()))


def metrics(s, w, zone_of: list[str] | None = None, required=None, delivered=None) -> dict:
    s = np.asarray(s, float)
    w = np.asarray(w, float)
    out = {
        "jain_w": round(weighted_jain(s, w), 4),
        "mean_s": round(weighted_mean(s, w), 4),
        "min_s": round(float(s.min()), 4),
        "objective": round(objective(s, w), 4),
        "dry_nodes": int((s < DRY_THRESHOLD).sum()),
        "nodes": int(len(s)),
    }
    if zone_of is not None:
        zones: dict[str, list[int]] = {}
        for i, z in enumerate(zone_of):
            zones.setdefault(z, []).append(i)
        zs = {z: weighted_mean(s[ix], w[ix]) for z, ix in zones.items()}
        out["zone_s"] = {z: round(v, 4) for z, v in sorted(zs.items())}
        out["min_zone_s"] = round(min(zs.values()), 4)
    if required is not None and delivered is not None:
        req = np.asarray(required, float)
        out["required_l"] = round(float(req.sum()), 1)
        out["delivered_l"] = round(float(np.minimum(np.asarray(delivered, float), req).sum()), 1)
        out["deficit_l"] = round(float((req * (1 - s)).sum()), 1)
    return out


def result_metrics(res) -> dict:
    return metrics(res.satisfaction, res.weights, res.zone_of, res.required_l, res.delivered_l)
