"""Hydraulic simulation harness (WNTR + EPANET 2.2, pressure-dependent demand).

All optimizers, the calibration filter and the disruption planner call the same
``HydraulicModel.simulate`` so every comparison uses one simulation and scoring
harness. The engine does not invent hydraulics: heads, flows and delivered
demands come from EPANET's pressure-driven analysis.
"""
from __future__ import annotations

import json
import tempfile
import threading
import time as _time
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import wntr
from wntr.network.controls import Control, ControlAction, SimTimeCondition
from wntr.network import LinkStatus

from ..config import settings


class NetworkError(ValueError):
    """Raised for invalid or unusable network inputs."""


@dataclass
class ValveWindow:
    valve: str
    open_min: int
    close_min: int
    turns: float  # opening in turns (<= full_turns)

    def as_dict(self) -> dict:
        return {"valve": self.valve, "open_min": self.open_min, "close_min": self.close_min,
                "turns": self.turns}

    @staticmethod
    def from_dict(d: dict) -> "ValveWindow":
        return ValveWindow(d["valve"], int(d["open_min"]), int(d["close_min"]), float(d["turns"]))


@dataclass
class Disruption:
    kind: str           # burst | power_cut | source_shortfall
    start_min: int
    end_min: int | None = None
    pipe: str | None = None
    factor: float = 1.0  # source_shortfall: remaining fraction of capacity

    @staticmethod
    def from_dict(d: dict) -> "Disruption":
        return Disruption(d["kind"], int(d["start_min"]), d.get("end_min"), d.get("pipe"),
                          float(d.get("factor", 1.0)))


@dataclass
class SimResult:
    times_min: np.ndarray            # (T,)
    node_ids: list[str]
    delivered_l: np.ndarray          # (N,) total delivered volume V_i
    required_l: np.ndarray           # (N,) R_i (after demand multiplier)
    satisfaction: np.ndarray         # (N,) S_i
    cum_satisfaction: np.ndarray     # (T, N) running S_i(t)
    pressure_m: np.ndarray           # (T, N)
    weights: np.ndarray              # (N,) population
    zone_of: list[str]
    runtime_s: float
    warnings: list[str] = field(default_factory=list)
    aux_ids: list[str] = field(default_factory=list)          # non-demand junctions (trunk, source)
    aux_pressure_m: np.ndarray | None = None                  # (T, M)

    def zone_satisfaction(self) -> dict[str, float]:
        out: dict[str, list] = {}
        for i, z in enumerate(self.zone_of):
            out.setdefault(z, []).append(i)
        return {z: float(np.average(self.satisfaction[ix], weights=self.weights[ix]))
                for z, ix in out.items()}


# "Closed" is represented as a near-zero-flow state rather than an EPANET CLOSED
# status: fully isolated sub-networks make EPANET's pressure-driven solver report
# spurious demand. A TCV with K=1e9 passes < 1e-4 L/s at 30 m differential.
CLOSED_K = 1.0e9
CLOSED_FLOW = 1.0e-7  # m3/s through the source FCV when the source is off


def valve_loss_coefficient(opening_fraction: float) -> float:
    """Approximate gate-valve minor-loss coefficient vs. opening fraction.

    K ~= 0.2 * f^-3.4 roughly follows published gate-valve tables (K~0.2 fully
    open, ~5.6 half open, ~24 quarter open). This is a modelling assumption.
    """
    f = min(1.0, max(0.03, opening_fraction))
    return 0.2 * f ** -3.4


def _configure(wn) -> None:
    wn.options.hydraulic.demand_model = "PDD"
    wn.options.hydraulic.required_pressure = settings.pdd_required_pressure_m
    wn.options.hydraulic.minimum_pressure = settings.pdd_minimum_pressure_m
    wn.options.hydraulic.pressure_exponent = 0.5
    # isolated zones (near-closed valves) are normal in intermittent supply
    wn.options.hydraulic.unbalanced = "CONTINUE"
    wn.options.hydraulic.unbalanced_value = 10
    wn.options.hydraulic.trials = 100
    wn.options.time.duration = settings.sim_duration_h * 3600
    wn.options.time.hydraulic_timestep = settings.hydraulic_step_s
    wn.options.time.report_timestep = settings.hydraulic_step_s
    wn.options.time.pattern_timestep = 3600
    for name in list(wn.control_name_list):
        wn.remove_control(name)


class HydraulicModel:
    """One loaded network. Not re-entrant: each worker should own an instance
    (use :meth:`clone`). A lock guards accidental concurrent use."""

    def __init__(self, inp_path: str | Path, meta: dict):
        self.inp_path = Path(inp_path)
        self.meta = meta
        try:
            self.wn = wntr.network.WaterNetworkModel(str(self.inp_path))
        except Exception as exc:  # WNTR raises many types for malformed inputs
            raise NetworkError(f"Could not parse EPANET network: {exc}") from exc
        self._validate()
        _configure(self.wn)
        self.node_ids = list(meta["nodes"].keys())
        self.zone_of = [meta["nodes"][n]["zone"] for n in self.node_ids]
        self.weights = np.array([meta["nodes"][n]["population"] for n in self.node_ids], float)
        self.base_required = np.array([meta["nodes"][n]["required_l"] for n in self.node_ids], float)
        self.base_demand = {n: self.wn.get_node(n).demand_timeseries_list[0].base_value
                            for n in self.node_ids}
        self.source = meta["source"]["link"]
        self.source_cap = meta["source"]["capacity_lps"] / 1000.0
        self.window = tuple(meta["source"]["window_min"])
        self.valves = meta["valves"]
        self._variants: dict[tuple, object] = {}
        self._tmp = tempfile.mkdtemp(prefix="jalsim_")
        self._lock = threading.Lock()
        self._n = 0

    # ------------------------------------------------------------------
    @classmethod
    def from_files(cls, inp: str | Path, zones_json: str | Path) -> "HydraulicModel":
        return cls(inp, json.loads(Path(zones_json).read_text()))

    def clone(self) -> "HydraulicModel":
        return HydraulicModel(self.inp_path, self.meta)

    def _validate(self) -> None:
        m = self.meta
        for key in ("nodes", "valves", "zones", "source"):
            if key not in m:
                raise NetworkError(f"zone metadata missing '{key}'")
        names = set(self.wn.node_name_list)
        missing = [n for n in m["nodes"] if n not in names]
        if missing:
            raise NetworkError(f"zone metadata references unknown nodes: {missing[:5]}")
        links = set(self.wn.link_name_list)
        bad = [v for v in m["valves"] if v not in links]
        if bad:
            raise NetworkError(f"zone metadata references unknown valves: {bad[:5]}")
        if m["source"]["link"] not in links:
            raise NetworkError("source link not found in network")
        if not self.wn.num_reservoirs and not self.wn.num_tanks:
            raise NetworkError("network has no reservoir or tank")

    # ------------------------------------------------------------------
    def _wn_for(self, burst_pipes: tuple):
        """Network variant where each burst pipe gets an isolation TCV in series
        (closing a pipe outright would isolate sub-networks; see CLOSED_K)."""
        if not burst_pipes:
            return self.wn
        if burst_pipes not in self._variants:
            wn = wntr.network.WaterNetworkModel(str(self.inp_path))
            _configure(wn)
            for p in burst_pipes:
                pipe = wn.get_link(p)
                a, b = pipe.start_node, pipe.end_node
                props = dict(length=pipe.length, diameter=pipe.diameter, roughness=pipe.roughness)
                wn.remove_link(p)
                mid = f"{p}_BRK"
                wn.add_junction(mid, elevation=(a.elevation + b.elevation) / 2,
                                coordinates=((a.coordinates[0] + b.coordinates[0]) / 2,
                                             (a.coordinates[1] + b.coordinates[1]) / 2))
                wn.add_pipe(p, a.name, mid, **props)
                wn.add_valve(f"{p}_ISO", mid, b.name, diameter=props["diameter"], valve_type="TCV",
                             initial_setting=0.0)
            self._variants[burst_pipes] = wn
        return self._variants[burst_pipes]

    def _ctl(self, name: str, link: str, attr: str, value, t_min: float) -> None:
        obj = self._cur.get_link(link)
        cond = SimTimeCondition(self._cur, "=", int(t_min * 60))
        self._cur.add_control(name, Control(cond, ControlAction(obj, attr, value)))

    def simulate(self, schedule: list[ValveWindow], multipliers: dict[str, float] | None = None,
                 disruptions: list[Disruption] | None = None) -> SimResult:
        with self._lock:
            return self._simulate(schedule, multipliers or {}, disruptions or [])

    def _simulate(self, schedule, multipliers, disruptions) -> SimResult:
        t0 = _time.perf_counter()
        bursts = tuple(sorted({d.pipe for d in disruptions if d.kind == "burst" and d.pipe}))
        for p in bursts:
            if p not in self.wn.pipe_name_list:
                raise NetworkError(f"burst references unknown pipe {p}")
        wn = self._cur = self._wn_for(bursts)
        for name in list(wn.control_name_list):
            wn.remove_control(name)
        # demand multipliers per zone
        for n in self.node_ids:
            m = multipliers.get(self.meta["nodes"][n]["zone"], 1.0)
            wn.get_node(n).demand_timeseries_list[0].base_value = self.base_demand[n] * m
        # all zone valves start closed
        for v in self.valves:
            link = wn.get_link(v)
            link.initial_status = LinkStatus.Active
            link.initial_setting = CLOSED_K
        k = 0
        for w in schedule:
            if w.valve not in self.valves:
                raise NetworkError(f"schedule references unknown valve {w.valve}")
            full = self.valves[w.valve]["full_turns"]
            if w.close_min <= w.open_min or w.turns <= 0:
                continue
            self._ctl(f"c{k}o", w.valve, "setting", valve_loss_coefficient(w.turns / full), w.open_min)
            self._ctl(f"c{k}c", w.valve, "setting", CLOSED_K, w.close_min)
            k += 1
        # source window (FCV) + disruptions on the source
        src = wn.get_link(self.source)
        src.initial_status = LinkStatus.Active
        src.initial_setting = CLOSED_FLOW
        w0, w1 = self.window
        changes: list[tuple[int, str, float]] = [(w0, "open", 1.0), (w1, "close", 0.0)]
        for d in disruptions:
            end = d.end_min if d.end_min is not None else settings.sim_duration_h * 60
            if d.kind == "power_cut":
                changes += [(d.start_min, "cut", 0.0), (end, "restore", 1.0)]
            elif d.kind == "source_shortfall":
                changes += [(d.start_min, "factor", d.factor), (end, "factor", 1.0)]
            elif d.kind == "burst":
                # burst pipe isolated for repair from start_min (until end_min if given)
                if not d.pipe:
                    raise NetworkError("burst requires a pipe")
                self._ctl(f"b{k}a", f"{d.pipe}_ISO", "setting", CLOSED_K, d.start_min)
                if d.end_min is not None:
                    self._ctl(f"b{k}b", f"{d.pipe}_ISO", "setting", 0.0, d.end_min)
                k += 1
            else:
                raise NetworkError(f"unknown disruption kind {d.kind}")
        # walk source state over time to emit consistent FCV controls
        factor, powered = 1.0, True
        changes.sort(key=lambda c: c[0])
        boundaries = sorted({c[0] for c in changes})
        for i, t in enumerate(boundaries):
            for (tt, kind, val) in changes:
                if tt != t:
                    continue
                if kind == "factor":
                    factor = val
                elif kind == "cut":
                    powered = False
                elif kind == "restore":
                    powered = True
            in_window = w0 <= t < w1
            if in_window and powered and factor > 0:
                self._ctl(f"s{i}", self.source, "setting", self.source_cap * factor, t)
            else:
                self._ctl(f"s{i}", self.source, "setting", CLOSED_FLOW, t)

        self._n += 1
        sim = wntr.sim.EpanetSimulator(wn)
        warnings: list[str] = []
        try:
            res = sim.run_sim(file_prefix=str(Path(self._tmp) / f"r{self._n % 4}"), version=2.2)
        except Exception as exc:
            raise NetworkError(f"EPANET failed: {exc}") from exc
        dem = res.node["demand"][self.node_ids].to_numpy()  # m3/s, (T, N)
        dem = np.clip(dem, 0.0, None)
        prs = res.node["pressure"][self.node_ids].to_numpy()
        # PDD definition: no delivery at or below minimum pressure. EPANET's PDA
        # regularisation leaves a ~1e-5 residue there; remove it.
        dem[prs <= settings.pdd_minimum_pressure_m + 0.05] = 0.0
        times = res.node["demand"].index.to_numpy() / 60.0
        dt = np.diff(np.append(times, times[-1] + settings.hydraulic_step_s / 60.0)) * 60.0
        vol_steps = dem * dt[:, None] * 1000.0  # litres per step
        cum = np.cumsum(vol_steps, axis=0)
        mult = np.array([multipliers.get(z, 1.0) for z in self.zone_of])
        required = self.base_required * mult
        delivered = cum[-1]
        sat = np.minimum(1.0, delivered / required)
        cum_sat = np.minimum(1.0, cum / required[None, :])
        demand_set = set(self.node_ids)
        aux = [n for n in wn.junction_name_list if n not in demand_set]
        aux_p = res.node["pressure"][aux].to_numpy() if aux else None
        return SimResult(times, self.node_ids, delivered, required, sat, cum_sat,
                         np.clip(prs, -5, None), self.weights, self.zone_of,
                         _time.perf_counter() - t0, warnings, aux, aux_p)
