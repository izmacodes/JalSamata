"""Precompute optimized schedules used as live-demo fallbacks (POST /api/demo/cached-optimized).

Writes data/demo_cache.json (synthetic ward) and data/<area>_cache.json for each
real-geometry area. Default multipliers, no disruptions.
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from jalsamata.config import DATA_DIR  # noqa: E402
from jalsamata.hydraulics.demo_ward import build  # noqa: E402
from jalsamata.hydraulics.simulator import HydraulicModel  # noqa: E402
from jalsamata.optimizer.heuristic import OptimizeConfig, Optimizer, manual_baseline  # noqa: E402
from jalsamata.realdata.build import build as build_real  # noqa: E402
from jalsamata.seed import REAL_AREAS  # noqa: E402

targets = [(build(), DATA_DIR / "demo_cache.json")]
targets += [(build_real(k), DATA_DIR / f"{k}_cache.json") for k in REAL_AREAS]
for (inp, zones), out_path in targets:
    m = HydraulicModel.from_files(inp, zones)
    out = Optimizer(m, cfg=OptimizeConfig(sim_budget=400, time_limit_s=120)).run(manual_baseline(m))
    out["computed_at"] = datetime.now(timezone.utc).isoformat()
    out.pop("history")
    out_path.write_text(json.dumps(out, indent=2))
    print(out_path.name, out["metrics"]["jain_w"], out["metrics"]["min_zone_s"], out["elapsed_s"], "s")
