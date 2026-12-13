"""Resident report trust engine.

Reports are ordinal: no water = 0, low pressure = 0.5, water came = 1.
Not every report is assumed accurate. Each report receives a weight from:

* reporter reputation  Beta(alpha, beta) -> trust = alpha / (alpha + beta), capped
  (bounded influence: no single device can dominate a zone);
* hydraulic plausibility: "water came" from a zone whose valve never opened before
  the report is physically impossible -> rejected; a tap time outside every open
  window is discounted;
* neighbour consistency: reports far from the zone's weighted median are discounted.

Zones become observations only when the effective sample size
n_eff = (sum w)^2 / sum w^2 reaches the quorum.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .config import settings

CATEGORY_VALUE = {"no_water": 0.0, "low_pressure": 0.5, "water_came": 1.0}
TAP_TOLERANCE_MIN = 15
OUTLIER_DISTANCE = 1.0  # only opposite extremes (no water vs water came)
OBS_VARIANCE_FLOOR = 0.05 ** 2  # model/representation error floor


@dataclass
class ReportIn:
    id: int
    reporter_id: int
    zone: str
    category: str
    alpha: float = settings.beta_prior_a
    beta: float = settings.beta_prior_b
    tap_time_min: int | None = None
    submitted_min: int | None = None


@dataclass
class ReportAssessment:
    id: int
    status: str          # accepted | discounted | rejected
    weight: float
    reasons: list[str] = field(default_factory=list)


@dataclass
class ZoneObservation:
    zone: str
    value: float
    variance: float
    n_reports: int
    n_eff: float
    quorum: bool


def reporter_trust(alpha: float, beta: float) -> float:
    """Posterior mean reliability of the reporter, Beta(alpha, beta)."""
    return alpha / (alpha + beta)


def reporter_weight(alpha: float, beta: float) -> float:
    """Report weight: odds of reliability relative to a neutral newcomer, squared to
    sharpen separation, and capped (bounded influence of any single device)."""
    t = reporter_trust(alpha, beta)
    odds = t / max(1e-6, 1 - t)
    return min(settings.max_reporter_weight, 0.5 * odds ** 2)


def effective_sample_size(weights) -> float:
    w = np.asarray(weights, float)
    s2 = float((w ** 2).sum())
    return 0.0 if s2 == 0 else float(w.sum()) ** 2 / s2


def _weighted_median(vals, w) -> float:
    order = np.argsort(vals)
    v, ww = np.asarray(vals)[order], np.asarray(w)[order]
    c = np.cumsum(ww)
    return float(v[np.searchsorted(c, c[-1] / 2.0)])


def _open_at(windows: list[tuple[int, int]], t: int, tol: int = 0) -> bool:
    return any(a - tol <= t <= b + tol for a, b in windows)


def assess(reports: list[ReportIn], open_windows: dict[str, list[tuple[int, int]]]
           ) -> tuple[list[ReportAssessment], dict[str, ZoneObservation]]:
    """open_windows: zone -> [(open_min, close_min)] actually scheduled/executed today."""
    out: dict[int, ReportAssessment] = {}
    by_zone: dict[str, list[ReportIn]] = {}
    for r in reports:
        if r.category not in CATEGORY_VALUE:
            out[r.id] = ReportAssessment(r.id, "rejected", 0.0, ["unknown category"])
            continue
        y = CATEGORY_VALUE[r.category]
        w = reporter_weight(r.alpha, r.beta)
        reasons: list[str] = []
        wins = open_windows.get(r.zone, [])
        if y > 0:
            if not wins:
                out[r.id] = ReportAssessment(r.id, "rejected", 0.0, ["zone valve never opened today"])
                continue
            if r.submitted_min is not None and r.submitted_min < min(a for a, _ in wins) - TAP_TOLERANCE_MIN:
                out[r.id] = ReportAssessment(r.id, "rejected", 0.0, ["reported water before valve opened"])
                continue
            if r.tap_time_min is not None and not _open_at(wins, r.tap_time_min, TAP_TOLERANCE_MIN):
                w *= 0.3
                reasons.append("tap time outside open window")
        out[r.id] = ReportAssessment(r.id, "accepted", w, reasons)
        by_zone.setdefault(r.zone, []).append(r)

    obs: dict[str, ZoneObservation] = {}
    for z, rs in by_zone.items():
        ids = [r.id for r in rs]
        vals = np.array([CATEGORY_VALUE[r.category] for r in rs])
        w = np.array([out[i].weight for i in ids])
        if len(rs) >= 3 and w.sum() > 0:
            med = _weighted_median(vals, w)
            for k, i in enumerate(ids):
                if abs(vals[k] - med) >= OUTLIER_DISTANCE:
                    w[k] *= 0.5
                    out[i].weight = float(w[k])
                    out[i].reasons.append("disagrees with neighbours")
        for i in ids:
            if out[i].reasons:
                out[i].status = "discounted"
        n_eff = effective_sample_size(w)
        value = float(w @ vals / w.sum()) if w.sum() > 0 else float("nan")
        # observation error from the actual (trust-weighted) spread of reports, never
        # below the nominal single-report sd: noisy zones are trusted less
        spread = float(w @ (vals - value) ** 2 / w.sum()) if w.sum() > 0 else 1.0
        var = max(spread, settings.report_obs_sd ** 2) / max(n_eff, 1e-6) + OBS_VARIANCE_FLOOR
        obs[z] = ZoneObservation(z, value, var, len(rs), round(n_eff, 3),
                                 n_eff >= settings.quorum_n_eff)
    return [out[r.id] for r in reports], obs


def reputation_updates(reports: list[ReportIn], obs: dict[str, ZoneObservation]
                       ) -> dict[int, tuple[float, float]]:
    """Beta reputation update against the zone consensus (only where quorum was met).
    Returns reporter_id -> (d_alpha, d_beta)."""
    upd: dict[int, list[float]] = {}
    for r in reports:
        o = obs.get(r.zone)
        if o is None or not o.quorum or r.category not in CATEGORY_VALUE:
            continue
        d = abs(CATEGORY_VALUE[r.category] - o.value)
        a, b = upd.setdefault(r.reporter_id, [0.0, 0.0])
        if d <= 0.25:
            upd[r.reporter_id] = [a + 1, b]
        elif d >= 0.5:
            upd[r.reporter_id] = [a, b + 1]
    return {k: (v[0], v[1]) for k, v in upd.items()}
