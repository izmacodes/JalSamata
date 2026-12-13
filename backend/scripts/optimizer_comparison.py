"""Compare the three optimizers on the demo ward with an equal simulation budget.

All three use the same HydraulicModel.simulate, objective F(x), and route-feasibility
check. Output: docs/results/optimizer_comparison.{json,md}. Benchmarks on published
networks are NOT included (see docs/TEST_PLAN.md: limitation disclosed).
"""
import json, sys, time
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from jalsamata.config import DATA_DIR
from jalsamata.equity import result_metrics
from jalsamata.hydraulics.simulator import HydraulicModel
from jalsamata.optimizer.benchmarks import Harness, bayesian_optimization, nsga2, run_heuristic
from jalsamata.optimizer.heuristic import manual_baseline

BUDGET = int(sys.argv[1]) if len(sys.argv) > 1 else 160
SEEDS = (0, 1, 2)
m = HydraulicModel.from_files(DATA_DIR / "demo_ward.inp", DATA_DIR / "demo_ward.zones.json")
base = result_metrics(m.simulate(manual_baseline(m)))
rows = []
for seed in SEEDS:
    r = run_heuristic(m, BUDGET, seed)
    rows.append({"method": r["method"], "seed": seed, "objective": r["objective"], "metrics": r["metrics"],
                 "sims": r["sims"], "elapsed_s": r["elapsed_s"]})
    print(rows[-1]["method"], seed, rows[-1]["objective"], r["elapsed_s"], flush=True)
    for fn in (bayesian_optimization, nsga2):
        h = Harness(m, budget=BUDGET)
        t0 = time.perf_counter()
        info = fn(h, seed=seed)
        f, sched, res = h.best
        rows.append({"method": info["method"], "seed": seed, "objective": round(float(f), 5),
                     "metrics": result_metrics(res) if res is not None else None, "sims": h.n,
                     "elapsed_s": round(time.perf_counter() - t0, 2),
                     "infeasible_frac": round(float(np.mean(np.array(h.trace) == -2.0)), 3),
                     **({"pareto_front": info["pareto_front"]} if "pareto_front" in info else {})})
        print(rows[-1]["method"], seed, rows[-1]["objective"], rows[-1]["elapsed_s"], flush=True)

out = Path(__file__).resolve().parents[2] / "docs" / "results"
out.mkdir(parents=True, exist_ok=True)
(out / "optimizer_comparison.json").write_text(json.dumps({"budget": BUDGET, "seeds": SEEDS, "manual_baseline": base, "runs": rows}, indent=2))
md = [f"Budget: {BUDGET} hydraulic simulations per run, seeds {list(SEEDS)}. Manual baseline: J_w {base['jain_w']}, "
      f"mean S {base['mean_s']:.3f}, min zone S {base['min_zone_s']:.3f}, F {base['objective']:.3f}.", "",
      "| Method | F(x) mean ± sd | J_w (mean) | Mean S (mean) | Min zone S (mean) | Time (s, mean) |", "|---|---|---|---|---|---|"]
for meth in dict.fromkeys(r["method"] for r in rows):
    rs = [r for r in rows if r["method"] == meth and r["metrics"]]
    F = [r["objective"] for r in rs]
    g = lambda k: np.mean([r["metrics"][k] for r in rs])
    md.append(f"| {meth} | {np.mean(F):.3f} ± {np.std(F):.3f} | {g('jain_w'):.3f} | {g('mean_s'):.3f} | {g('min_zone_s'):.3f} | {np.mean([r['elapsed_s'] for r in rs]):.1f} |")
(out / "optimizer_comparison.md").write_text("\n".join(md) + "\n")
print("\n".join(md))
