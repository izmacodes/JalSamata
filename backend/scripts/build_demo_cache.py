"""Precompute the optimized demo schedule used as a fallback (POST /api/demo/cached-optimized)."""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from jalsamata.config import DATA_DIR  # noqa: E402
from jalsamata.hydraulics.demo_ward import build  # noqa: E402
from jalsamata.hydraulics.simulator import HydraulicModel  # noqa: E402
from jalsamata.optimizer.heuristic import OptimizeConfig, Optimizer, manual_baseline  # noqa: E402

inp, zones = build()
m = HydraulicModel.from_files(inp, zones)
out = Optimizer(m, cfg=OptimizeConfig(sim_budget=400, time_limit_s=120)).run(manual_baseline(m))
out["computed_at"] = datetime.now(timezone.utc).isoformat()
out.pop("history")
(DATA_DIR / "demo_cache.json").write_text(json.dumps(out, indent=2))
print("cached:", out["metrics"]["jain_w"], out["metrics"]["min_zone_s"], out["elapsed_s"], "s")
