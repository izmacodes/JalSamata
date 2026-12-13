"""Reproducible calibration-robustness experiment at 0/10/20/30% unreliable reporters.

For each noise level and seed: generate D days of synthetic reports from the hidden
true multipliers, run trust assessment + EnKF each day (posterior of day d is the
prior of day d+1) and update reporter reputation against zone consensus.
Reports RMSE between estimated and true multipliers, and whether each perturbed zone
moved in the expected direction. Output: docs/results/noise_experiment.{json,md}.
"""
import json, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from jalsamata.config import DATA_DIR
from jalsamata.hydraulics.simulator import HydraulicModel
from jalsamata.optimizer.heuristic import manual_baseline
from jalsamata.synthetic import generate_reports, DEMO_TRUE_MULTIPLIERS as T
from jalsamata.trust import ReportIn, assess, reputation_updates
from jalsamata.calibration import run_enkf
from jalsamata.config import settings

def main(seeds=(1, 2, 3), days=3, use_trust=True):
    m = HydraulicModel.from_files(DATA_DIR / "demo_ward.inp", DATA_DIR / "demo_ward.zones.json")
    sched = manual_baseline(m)
    wins = {}
    for w in sched:
        wins.setdefault(m.valves[w.valve]["zone"], []).append((w.open_min, w.close_min))
    zones = list(T)
    rmse0 = float(np.sqrt(np.mean([(1 - T[z]) ** 2 for z in zones])))
    rows = []
    for noise in (0.0, 0.1, 0.2, 0.3):
        per_seed = []
        for seed in seeds:
            prior = {z: 1.0 for z in zones}
            prior_sd = None
            rep = {}
            day_rmse = []
            for d in range(days):
                reps = generate_reports(m, sched, T, per_street=3, noise=noise, seed=seed * 100 + d, noise_seed=seed)
                ids = {}
                ri = []
                for i, r in enumerate(reps):
                    rid = ids.setdefault(r["device"], len(ids))
                    a, b = rep.get(rid, (settings.beta_prior_a, settings.beta_prior_b)) if use_trust else (2, 2)
                    ri.append(ReportIn(i, rid, r["zone"], r["category"], a, b, r["tap_time_min"]))
                _, obs = assess(ri, wins)
                out = run_enkf(m, sched, prior, obs, seed=seed * 10 + d, prior_sd=prior_sd)
                prior, prior_sd = out["posterior"], out.get("posterior_sd")
                if use_trust:
                    for rid, (da, db) in reputation_updates(ri, obs).items():
                        a, b = rep.get(rid, (settings.beta_prior_a, settings.beta_prior_b))
                        rep[rid] = (a + da, b + db)
                day_rmse.append(float(np.sqrt(np.mean([(prior[z] - T[z]) ** 2 for z in zones]))))
            moved = {z: (prior[z] - 1.0) * (T[z] - 1.0) > 0 for z in zones if T[z] != 1.0}
            per_seed.append({"seed": seed, "rmse_by_day": [round(x, 4) for x in day_rmse],
                             "posterior": prior, "direction_correct": moved})
        final = [s["rmse_by_day"][-1] for s in per_seed]
        dir_ok = np.mean([np.mean(list(s["direction_correct"].values())) for s in per_seed])
        rows.append({"noise": noise, "rmse_prior": round(rmse0, 4),
                     "rmse_day1_mean": round(float(np.mean([s["rmse_by_day"][0] for s in per_seed])), 4),
                     "rmse_final_mean": round(float(np.mean(final)), 4),
                     "rmse_final_sd": round(float(np.std(final)), 4),
                     "direction_correct_frac": round(float(dir_ok), 3), "seeds": per_seed})
        print(f"noise {noise:.0%}: prior {rmse0:.3f} day1 {rows[-1]['rmse_day1_mean']:.3f} "
              f"day{days} {rows[-1]['rmse_final_mean']:.3f}±{rows[-1]['rmse_final_sd']:.3f} "
              f"direction-correct {dir_ok:.0%}", flush=True)
    outdir = Path(__file__).resolve().parents[2] / "docs" / "results"
    outdir.mkdir(parents=True, exist_ok=True)
    (outdir / "noise_experiment.json").write_text(json.dumps(
        {"true_multipliers": T, "seeds": list(seeds), "days": days, "rows": rows}, indent=2))
    md = ["| Unreliable reporters | RMSE prior | RMSE after day 1 | RMSE after day %d (mean ± sd) | Perturbed zones moved in correct direction |" % days,
          "|---|---|---|---|---|"]
    for r in rows:
        md.append(f"| {r['noise']:.0%} | {r['rmse_prior']:.3f} | {r['rmse_day1_mean']:.3f} | "
                  f"{r['rmse_final_mean']:.3f} ± {r['rmse_final_sd']:.3f} | {r['direction_correct_frac']:.0%} |")
    (outdir / "noise_experiment.md").write_text("\n".join(md) + "\n")

if __name__ == "__main__":
    main()
