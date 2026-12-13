"""Synthetic demo ward generator.

Produces an EPANET 2.2 ``.inp`` file plus a zone-assignment JSON. THE DATA IS
SYNTHETIC: geometry, elevations, populations and pipe properties are invented to
reproduce the typical head-end / tail-end inequity of intermittent supply. It is
not a survey of any real town.

Layout: an elevated service reservoir (ESR) feeds a trunk main through a flow
control valve (the source, open only during the supply window). Eight zones hang
off the trunk, each behind a throttle-control valve (TCV) operated by a valveman.
Zones further from the ESR and on higher ground are disadvantaged.
"""
from __future__ import annotations

import json
import math
import random
from pathlib import Path

import wntr

from ..config import DATA_DIR, settings

LAT0, LON0 = 12.3050, 76.6400  # synthetic anchor for map display only
M_PER_DEG_LAT = 111_320.0


def local_to_lonlat(x: float, y: float) -> tuple[float, float]:
    lon = LON0 + x / (M_PER_DEG_LAT * math.cos(math.radians(LAT0)))
    lat = LAT0 + y / M_PER_DEG_LAT
    return round(lon, 6), round(lat, 6)


# zone id, trunk node, side (+1 north / -1 south), x-offset, base elevation, valve full turns
ZONES = [
    ("A", "T1", +1, -60, 80.0, 12, "Gandhi Nagar"),
    ("B", "T1", -1, 60, 81.0, 12, "Ashok Colony"),
    ("C", "T2", +1, 0, 84.0, 12, "Nehru Street"),
    ("D", "T3", -1, 0, 86.0, 10, "Temple Road"),
    ("E", "T4", +1, 0, 89.0, 10, "Market Lane"),
    ("F", "T5", -1, 0, 91.0, 10, "Weavers Colony"),
    ("G", "T6", +1, -40, 95.5, 8, "Hill View Layout"),
    ("H", "T6", -1, 80, 93.5, 8, "Tank Bund Road"),
]
TRUNK = [("T0", 150, 79.0), ("T1", 450, 80.0), ("T2", 800, 82.0), ("T3", 1150, 84.0),
         ("T4", 1500, 86.0), ("T5", 1850, 88.0), ("T6", 2200, 90.0)]
TRUNK_DIAM = {"T0": 0.35, "T1": 0.35, "T2": 0.30, "T3": 0.30, "T4": 0.25, "T5": 0.25, "T6": 0.20}
LANDMARKS = ["near Hanuman temple", "opposite ration shop", "beside primary school",
             "next to bus stop", "behind panchayat office", "near peepal tree",
             "corner of milk dairy", "opposite PHC"]

ESR_HEAD_M = 117.0
SOURCE_CAPACITY_LPS = 125.0
SOURCE_WINDOW = (5 * 60, 11 * 60)  # minutes after midnight
DESIRED_FILL_H = 2.0  # hours at full pressure needed to meet R_i


def build(out_dir: Path = DATA_DIR, seed: int = 7) -> tuple[Path, Path]:
    rng = random.Random(seed)
    wn = wntr.network.WaterNetworkModel()
    wn.options.time.duration = settings.sim_duration_h * 3600
    wn.options.time.hydraulic_timestep = settings.hydraulic_step_s
    wn.options.time.report_timestep = settings.hydraulic_step_s
    wn.options.time.pattern_timestep = 3600
    wn.options.hydraulic.inpfile_units = "LPS"
    wn.options.hydraulic.headloss = "H-W"

    meta: dict = {
        "name": "Demo Ward 7 (synthetic)",
        "synthetic": True,
        "coord_system": "lonlat",
        "source": {"link": "SRC", "capacity_lps": SOURCE_CAPACITY_LPS,
                   "window_min": list(SOURCE_WINDOW)},
        "zones": {}, "nodes": {}, "valves": {}, "depot": None,
    }

    wn.add_reservoir("ESR", base_head=ESR_HEAD_M, coordinates=local_to_lonlat(-150, 0))
    wn.add_junction("S0", elevation=78.0, coordinates=local_to_lonlat(0, 0))
    wn.add_pipe("P_ESR", "ESR", "S0", length=150, diameter=0.35, roughness=120)
    prev = "S0"
    prev_x = 0
    for tid, x, z in TRUNK:
        wn.add_junction(tid, elevation=z, coordinates=local_to_lonlat(x, 0))
        if prev == "S0":
            wn.add_valve("SRC", "S0", tid, diameter=0.35, valve_type="FCV",
                         initial_setting=SOURCE_CAPACITY_LPS / 1000.0)
        else:
            wn.add_pipe(f"PT_{tid}", prev, tid, length=x - prev_x,
                        diameter=TRUNK_DIAM[tid], roughness=105)
        prev, prev_x = tid, x
    meta["depot"] = {"node": "S0", "label": "Waterworks office", "lonlat": local_to_lonlat(0, 0)}

    for zi, (zid, trunk, side, xoff, zbase, turns, zname) in enumerate(ZONES):
        tx = dict((t[0], t[1]) for t in TRUNK)[trunk]
        root = f"{zid}0"
        rx, ry = tx + xoff, side * 120
        wn.add_junction(root, elevation=zbase, coordinates=local_to_lonlat(rx, ry))
        vid = f"V_{zid}"
        wn.add_valve(vid, trunk, root, diameter=0.15, valve_type="TCV", initial_setting=0.2)
        meta["valves"][vid] = {
            "zone": zid, "full_turns": turns, "diameter_mm": 150,
            "landmark": f"{zname}, {LANDMARKS[zi]}",
            "lonlat": local_to_lonlat(rx - 10, ry * 0.6),
        }
        # 2 x 4 ladder grid of streets downstream of the valve
        grid = {}
        for r in range(2):
            for c in range(4):
                nid = f"{zid}{r * 4 + c + 1}"
                nx = rx + (c - 1.5) * 90  # display spacing; pipe lengths are set explicitly below
                ny = ry + side * (110 + r * 120)
                elev = zbase + 0.6 * c + 1.2 * r + rng.uniform(-0.4, 0.4)
                wn.add_junction(nid, elevation=round(elev, 2), coordinates=local_to_lonlat(nx, ny))
                grid[(r, c)] = nid
                pop = rng.randint(180, 380)
                meta["nodes"][nid] = {"zone": zid, "population": pop,
                                      "street_code": f"{zid}{r * 4 + c + 1}".lower(),
                                      "street_name": f"{zname} Cross {r * 4 + c + 1}"}
        wn.add_pipe(f"P_{root}", root, grid[(0, 1)], length=130, diameter=0.15, roughness=100)
        wn.add_pipe(f"P_{root}b", root, grid[(0, 2)], length=130, diameter=0.10, roughness=100)
        for r in range(2):
            for c in range(3):
                wn.add_pipe(f"P_{grid[(r, c)]}_{grid[(r, c + 1)]}", grid[(r, c)], grid[(r, c + 1)],
                            length=130, diameter=0.10 if r == 0 else 0.08, roughness=95)
        for c in (0, 3):
            wn.add_pipe(f"P_{grid[(0, c)]}_{grid[(1, c)]}", grid[(0, c)], grid[(1, c)],
                        length=120, diameter=0.08, roughness=95)
        meta["zones"][zid] = {"name": zname, "valve": vid, "root": root,
                              "nodes": [grid[(r, c)] for r in range(2) for c in range(4)]}

    # demands: desired flow at full pressure such that DESIRED_FILL_H hours meets R_i
    for nid, n in meta["nodes"].items():
        r_l = n["population"] * settings.lpcd
        n["required_l"] = r_l
        wn.get_node(nid).demand_timeseries_list[0].base_value = r_l / 1000.0 / (DESIRED_FILL_H * 3600)

    out_dir.mkdir(parents=True, exist_ok=True)
    inp = out_dir / "demo_ward.inp"
    zones = out_dir / "demo_ward.zones.json"
    wntr.network.write_inpfile(wn, str(inp), units="LPS")
    zones.write_text(json.dumps(meta, indent=2))
    return inp, zones


if __name__ == "__main__":
    print(build())
