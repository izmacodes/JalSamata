"""Synthetic resident reports (DEMO / VALIDATION ONLY — clearly labelled synthetic).

A hidden "true" set of zone demand multipliers stands in for reality (e.g.
unregistered connections in a zone). The truth is simulated with EPANET and each
street's residents report a category drawn so that E[value] = true S_i:

    S >= 0.5:  water_came w.p. 2S-1, low_pressure otherwise
    S <  0.5:  low_pressure w.p. 2S, no_water otherwise

A fraction ``noise`` of reporting devices is unreliable: their reports are
uniformly random categories (persisting across days, so reputation can learn).
"""
from __future__ import annotations

import hashlib

import numpy as np

from .hydraulics.simulator import Disruption, HydraulicModel, ValveWindow

CATS = ["no_water", "low_pressure", "water_came"]
DEMO_TRUE_MULTIPLIERS = {"A": 1.0, "B": 0.85, "C": 1.35, "D": 1.0, "E": 1.25, "F": 1.0, "G": 1.0, "H": 1.3}


def _device_is_noisy(device: str, noise: float, noise_seed: int) -> bool:
    digest = hashlib.sha256(f"{device}|{noise_seed}".encode()).digest()
    return int.from_bytes(digest[:8], "big") / 2 ** 64 < noise


def draw_category(s: float, rng: np.random.Generator) -> str:
    u = rng.random()
    if s >= 0.5:
        return "water_came" if u < 2 * s - 1 else "low_pressure"
    return "low_pressure" if u < 2 * s else "no_water"


def generate_reports(model: HydraulicModel, schedule: list[ValveWindow], true_mult: dict[str, float],
                     per_street: int = 3, noise: float = 0.0, seed: int = 0, noise_seed: int = 0,
                     disruptions: list[Disruption] | None = None) -> list[dict]:
    rng = np.random.default_rng(seed)
    res = model.simulate(schedule, true_mult, disruptions)
    open_by_zone: dict[str, list[tuple[int, int]]] = {}
    for w in schedule:
        open_by_zone.setdefault(model.valves[w.valve]["zone"], []).append((w.open_min, w.close_min))
    out = []
    for i, nid in enumerate(res.node_ids):
        meta = model.meta["nodes"][nid]
        wins = open_by_zone.get(meta["zone"], [])
        for k in range(per_street):
            cat = draw_category(float(res.satisfaction[i]), rng)
            dev = f"synthetic-{nid}-{k}"
            noisy = _device_is_noisy(dev, noise, noise_seed)
            if noisy:
                cat = CATS[int(rng.integers(0, 3))]
            tap = None
            if wins and rng.random() < 0.5:
                a, b = wins[0]
                tap = int(rng.integers(a, b + 1))
            out.append({"node": nid, "zone": meta["zone"], "street_code": meta["street_code"],
                        "category": cat, "tap_time_min": tap, "device": dev,
                        "noisy": noisy, "true_s": round(float(res.satisfaction[i]), 3)})
    return out
