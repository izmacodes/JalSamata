"""Ensemble Kalman Filter calibration of zone demand multipliers (live MVP).

State x: one demand multiplier per zone (bounded to [0.5, 2.0]).
Observation y: trust-weighted mean resident report per zone that met quorum.
Observation operator h(x): model-predicted population-weighted zone satisfaction
S_z obtained by running the hydraulic model with multipliers x.

Update (stochastic EnKF with perturbed observations):
    A      = inflation * (X - mean(X))                 covariance inflation
    C_xy   = A H'^T / (N-1),  C_yy = H' H'^T / (N-1)
    K      = C_xy (C_yy + R)^-1
    d_j    = clip(y + e_j - h(x_j), +/- c * sqrt(diag(C_yy + R)))   robust clipping
    x_j   <- clip(x_j + K d_j, 0.5, 2.0)

Pipe-roughness calibration is NOT part of the live MVP; it is a documented
future/offline extension.
"""
from __future__ import annotations

import time
from typing import Callable

import numpy as np

from .config import settings
from .hydraulics.simulator import Disruption, HydraulicModel, ValveWindow
from .trust import ZoneObservation

LOCALIZATION_CROSS = 0.2
PRIOR_SD_FLOOR = 0.08
MAX_STEP = 0.2  # max change of any multiplier per calibration run


def run_enkf(model: HydraulicModel, schedule: list[ValveWindow], prior: dict[str, float],
             observations: dict[str, ZoneObservation], disruptions: list[Disruption] | None = None,
             n_members: int | None = None, seed: int = 3, prior_sd: dict[str, float] | None = None,
             progress: Callable[[dict], None] | None = None) -> dict:
    t0 = time.perf_counter()
    rng = np.random.default_rng(seed)
    N = n_members or settings.enkf_members
    zones = list(model.meta["zones"].keys())
    obs = [o for o in observations.values() if o.quorum and np.isfinite(o.value)]
    if not obs:
        return {"status": "skipped", "reason": "no zone reached the report quorum",
                "prior": prior, "posterior": dict(prior), "observed_zones": []}
    oz = [o.zone for o in obs]
    y = np.array([o.value for o in obs])
    R = np.diag([o.variance for o in obs])
    lo, hi = settings.multiplier_min, settings.multiplier_max

    x0 = np.array([prior.get(z, 1.0) for z in zones])
    # log-normal prior spread around the current estimate
    # prior spread: carried from the previous posterior when available (sequential
    # filtering), floored so the filter never becomes overconfident
    sd = np.array([max(PRIOR_SD_FLOOR, (prior_sd or {}).get(z, settings.enkf_prior_sd)) for z in zones])
    rel = sd / np.maximum(x0, 1e-6)
    X = np.clip(x0[None, :] * np.exp(rng.normal(0, 1, (N, len(zones))) * rel[None, :]), lo, hi)
    HX = np.empty((N, len(oz)))
    for j in range(N):
        res = model.simulate(schedule, dict(zip(zones, X[j])), disruptions)
        zs = res.zone_satisfaction()
        HX[j] = [zs[z] for z in oz]
        if progress and j % 5 == 0:
            progress({"member": j + 1, "of": N})
    xm, hm = X.mean(0), HX.mean(0)
    A = settings.enkf_inflation * (X - xm)
    Hp = settings.enkf_inflation * (HX - hm)
    Cxy = A.T @ Hp / (N - 1)
    Cyy = Hp.T @ Hp / (N - 1)
    S = Cyy + R
    # covariance localization: a zone's multiplier is mostly informed by its own
    # residents; cross-zone gains are tapered to suppress spurious correlations
    rho = np.array([[1.0 if z == o else LOCALIZATION_CROSS for o in oz] for z in zones])
    K = (rho * Cxy) @ np.linalg.pinv(S)
    bound = settings.enkf_clip * np.sqrt(np.diag(S))
    Xa = np.empty_like(X)
    clipped = 0
    for j in range(N):
        e = rng.multivariate_normal(np.zeros(len(oz)), R)
        d = y + e - (hm + Hp[j])
        dc = np.clip(d, -bound, bound)
        clipped += int(np.sum(dc != d))
        Xa[j] = np.clip(xm + A[j] + K @ dc, lo, hi)
    # bounded influence of a single calibration run
    post = np.clip(Xa.mean(0), x0 - MAX_STEP, x0 + MAX_STEP)
    return {
        "status": "ok",
        "zones": zones,
        "observed_zones": oz,
        "observations": {o.zone: {"value": round(o.value, 3), "variance": round(o.variance, 4),
                                  "n_eff": o.n_eff, "n_reports": o.n_reports} for o in obs},
        "predicted_prior": {z: round(float(v), 3) for z, v in zip(oz, hm)},
        "prior": {z: round(float(v), 4) for z, v in zip(zones, x0)},
        "posterior": {z: round(float(v), 4) for z, v in zip(zones, post)},
        "posterior_sd": {z: round(float(v), 4) for z, v in zip(zones, Xa.std(0))},
        "clipped_innovations": clipped,
        "members": N,
        "inflation": settings.enkf_inflation,
        "clip_factor": settings.enkf_clip,
        "localization_cross": LOCALIZATION_CROSS,
        "max_step": MAX_STEP,
        "elapsed_s": round(time.perf_counter() - t0, 2),
    }
