"""Unit tests for the engineering modules (independent of the API/database)."""
import math

import numpy as np
import pytest

from jalsamata.calibration import run_enkf
from jalsamata.config import DATA_DIR, settings
from jalsamata.disruption import replan, tanker_plan
from jalsamata.equity import metrics, objective, satisfaction, weighted_jain, weighted_mean
from jalsamata.hydraulics.demo_ward import build
from jalsamata.hydraulics.simulator import Disruption, HydraulicModel, NetworkError, ValveWindow
from jalsamata.optimizer.heuristic import OptimizeConfig, Optimizer, manual_baseline
from jalsamata.routing import events_from_schedule, quick_feasible, service_s, solve_routes, travel_s
from jalsamata.synthetic import DEMO_TRUE_MULTIPLIERS, generate_reports
from jalsamata.trust import ReportIn, assess, effective_sample_size, reporter_trust, reputation_updates


@pytest.fixture(scope="module")
def model():
    inp, zones = build()
    return HydraulicModel.from_files(inp, zones)


# ------------------------------------------------------------------ equity formulas
def test_satisfaction_capped_and_validated():
    assert satisfaction([50, 200, 0], [100, 100, 100]).tolist() == [0.5, 1.0, 0.0]
    with pytest.raises(ValueError):
        satisfaction([1], [0])


def test_jain_matches_hand_computation():
    s, w = np.array([1.0, 0.5, 0.0]), np.array([1.0, 2.0, 1.0])
    # (1*1 + 2*.5 + 0)^2 / ((4) * (1 + 2*.25)) = 4 / 6
    assert weighted_jain(s, w) == pytest.approx(4 / 6)
    assert weighted_mean(s, w) == pytest.approx(0.5)


def test_jain_properties():
    w = np.random.default_rng(0).uniform(1, 5, 50)
    assert weighted_jain(np.full(50, 0.7), w) == pytest.approx(1.0)
    one = np.zeros(50); one[3] = 1.0
    assert weighted_jain(one, np.ones(50)) == pytest.approx(1 / 50)
    s = np.random.default_rng(1).uniform(0, 1, 50)
    assert 1 / 50 <= weighted_jain(s, w) <= 1.0


def test_objective_penalty():
    w = np.ones(4)
    s = np.array([0.9, 0.9, 0.9, 0.2])
    j, m = weighted_jain(s, w), weighted_mean(s, w)
    assert objective(s, w, tau=0.5, mu=2) == pytest.approx(j * m - 2 * 0.3)
    assert objective(np.full(4, 0.8), w, tau=0.5, mu=2) == pytest.approx(0.8)


def test_metrics_dry_nodes_and_zones():
    mt = metrics(np.array([0.05, 1, 0.5, 0.0]), np.ones(4), ["A", "A", "B", "B"], [10, 10, 10, 10], [0.5, 20, 5, 0])
    assert mt["dry_nodes"] == 2 and mt["zone_s"] == {"A": 0.525, "B": 0.25} and mt["min_zone_s"] == 0.25
    assert mt["deficit_l"] == pytest.approx(10 * (0.95 + 0 + 0.5 + 1))


# ------------------------------------------------------------------ hydraulics
def test_simulation_mass_balance(model):
    res = model.simulate(manual_baseline(model))
    cap_l = model.source_cap * 1000 * (model.window[1] - model.window[0]) * 60
    assert 0 < res.delivered_l.sum() <= cap_l * 1.01  # cannot deliver more than the source supplies
    assert np.all((res.satisfaction >= 0) & (res.satisfaction <= 1))


def test_closed_zone_gets_no_water(model):
    res = model.simulate([ValveWindow("V_A", 300, 420, 12)])
    zs = res.zone_satisfaction()
    assert zs["A"] > 0.3
    assert all(zs[z] < 0.01 for z in "BCDEFGH")


def test_no_supply_outside_source_window(model):
    res = model.simulate([ValveWindow("V_A", 700, 900, 12)])  # window is 05:00-11:00
    i = [k for k, z in enumerate(res.zone_of) if z == "A"]
    assert res.satisfaction[i].max() < 0.01


def test_elevation_inequity_exists(model):
    zs = model.simulate([ValveWindow(f"V_{z}", 300, 660, model.valves[f"V_{z}"]["full_turns"])
                         for z in "ABCDEFGH"]).zone_satisfaction()
    assert zs["A"] > 0.9 and zs["G"] < 0.2  # tail-end, elevated zone starves when all open


def test_demand_multiplier_reduces_satisfaction(model):
    base = manual_baseline(model)
    a = model.simulate(base).zone_satisfaction()["C"]
    b = model.simulate(base, {"C": 1.6}).zone_satisfaction()["C"]
    assert b < a


def test_invalid_network_rejected(tmp_path):
    bad = tmp_path / "bad.inp"
    bad.write_text("[JUNCTIONS]\n garbage line here\n")
    with pytest.raises(NetworkError):
        HydraulicModel(bad, {"nodes": {}, "valves": {}, "zones": {}, "source": {"link": "x"}})
    inp, zones = build(tmp_path)
    import json
    meta = json.loads(zones.read_text())
    meta["valves"]["V_NOPE"] = meta["valves"]["V_A"]
    with pytest.raises(NetworkError):
        HydraulicModel(inp, meta)


def test_disruptions_reduce_supply(model):
    base = manual_baseline(model)
    ok = model.simulate(base).delivered_l.sum()
    for d in (Disruption("power_cut", 360, 480), Disruption("source_shortfall", 330, None, factor=0.5),
              Disruption("burst", 330, None, pipe="PT_T4")):
        assert model.simulate(base, disruptions=[d]).delivered_l.sum() < ok * 0.97, d.kind


# ------------------------------------------------------------------ optimizer
def test_optimizer_improves_and_respects_constraints(model):
    base = manual_baseline(model)
    out = Optimizer(model, cfg=OptimizeConfig(sim_budget=60)).run(base)
    assert out["objective"] > out["history"][0]["objective"]
    assert out["metrics"]["jain_w"] > out["baseline_metrics"]["jain_w"]
    assert out["n_simulations"] <= 60
    w0, w1 = model.window
    for w in out["schedule"]:
        assert w0 <= w["open_min"] < w["close_min"] <= w1
        assert w["open_min"] % 5 == 0 and w["close_min"] % 5 == 0
        assert 0 < w["turns"] <= model.valves[w["valve"]]["full_turns"]
        assert (w["turns"] * 4) == int(w["turns"] * 4)  # quarter turns
    evs = events_from_schedule([ValveWindow.from_dict(w) for w in out["schedule"]], model.valves)
    assert quick_feasible(evs, 2, tuple(model.meta["depot"]["lonlat"]))


# ------------------------------------------------------------------ routing
def test_service_and_travel_time():
    assert service_s(4) == settings.service_base_s + 4 * settings.service_per_turn_s
    a, b = (76.64, 12.305), (76.65, 12.305)
    assert travel_s(a, b, "walk") == pytest.approx(travel_s(a, b, "bicycle") * settings.bicycle_kmh / settings.walk_kmh)


def test_ortools_routes_feasible(model):
    out = Optimizer(model, cfg=OptimizeConfig(sim_budget=20)).run(manual_baseline(model))
    evs = events_from_schedule([ValveWindow.from_dict(w) for w in out["schedule"]], model.valves)
    sol = solve_routes(evs, [{"id": 1, "mode": "bicycle"}, {"id": 2, "mode": "bicycle"}],
                       tuple(model.meta["depot"]["lonlat"]), time_limit_s=2)
    assert sol["status"] == "ok" and not sol["unassigned"]
    served = [st["event_id"] for r in sol["routes"] for st in r["steps"]]
    assert sorted(served) == sorted(e.id for e in evs)
    tol = settings.tw_tolerance_min
    for r in sol["routes"]:
        prev = -1
        for st in r["steps"]:
            assert abs(st["planned_min"] - st["target_min"]) <= tol + 1e-6
            assert st["planned_min"] >= prev
            prev = st["planned_min"]


def test_routing_reports_impossible_events():
    ll = (76.64, 12.305)
    from jalsamata.routing import Event
    far = (76.80, 12.40)  # ~20 km away, same minute
    evs = [Event("a", "V", 300, "OPEN", 4, ll), Event("b", "V2", 301, "OPEN", 4, far)]
    sol = solve_routes(evs, [{"id": 1, "mode": "walk"}], ll, time_limit_s=1)
    assert sol["unassigned"]  # reported, never silently dropped
    assert not quick_feasible(evs, 1, ll, "walk")


# ------------------------------------------------------------------ trust
def test_trust_and_neff():
    assert reporter_trust(2, 2) == 0.5
    assert effective_sample_size([1, 1, 1, 1]) == pytest.approx(4)
    assert effective_sample_size([1, 0, 0, 0]) == pytest.approx(1)


def test_assess_rejects_physically_impossible_reports():
    reps = [ReportIn(1, 1, "A", "water_came"), ReportIn(2, 2, "B", "water_came", tap_time_min=100),
            ReportIn(3, 3, "B", "no_water"), ReportIn(4, 4, "B", "bogus")]
    a, obs = assess(reps, {"B": [(300, 400)]})
    st = {x.id: x for x in a}
    assert st[1].status == "rejected"                      # valve never opened
    assert st[2].status == "discounted" and st[2].weight < st[3].weight  # tap time outside window
    assert st[4].status == "rejected"
    assert "A" not in obs


def test_quorum_and_outliers():
    reps = [ReportIn(i, i, "A", "water_came") for i in range(6)] + [ReportIn(9, 9, "A", "no_water")]
    a, obs = assess(reps, {"A": [(300, 400)]})
    assert {x.id: x.status for x in a}[9] == "discounted"
    assert obs["A"].quorum and obs["A"].value > 0.85
    _, obs2 = assess(reps[:2], {"A": [(300, 400)]})
    assert not obs2["A"].quorum  # 2 reports cannot reach n_eff >= 3


def test_reputation_moves_with_consensus():
    reps = [ReportIn(i, i, "A", "water_came") for i in range(6)] + [ReportIn(9, 9, "A", "no_water")]
    _, obs = assess(reps, {"A": [(300, 400)]})
    upd = reputation_updates(reps, obs)
    assert upd[0] == (1, 0) and upd[9] == (0, 1)


# ------------------------------------------------------------------ calibration
def _obs_from_truth(model, sched, truth, noise=0.0, seed=1):
    reps = generate_reports(model, sched, truth, per_street=4, noise=noise, seed=seed)
    wins = {}
    for w in sched:
        wins.setdefault(model.valves[w.valve]["zone"], []).append((w.open_min, w.close_min))
    _, obs = assess([ReportIn(i, i, r["zone"], r["category"]) for i, r in enumerate(reps)], wins)
    return obs


def test_enkf_moves_multipliers_in_expected_direction(model):
    sched = manual_baseline(model)
    truth = {z: 1.0 for z in "ABCDEFGH"} | {"C": 1.5, "D": 1.5}
    out = run_enkf(model, sched, {}, _obs_from_truth(model, sched, truth), seed=5)
    assert out["status"] == "ok" and out["members"] == 40
    assert out["posterior"]["C"] > 1.05 and out["posterior"]["D"] > 1.05
    for z, v in out["posterior"].items():
        assert settings.multiplier_min <= v <= settings.multiplier_max


def test_enkf_bounded_and_skips_without_quorum(model):
    sched = manual_baseline(model)
    out = run_enkf(model, sched, {}, {})
    assert out["status"] == "skipped"
    truth = {z: 2.0 for z in "ABCDEFGH"}
    out = run_enkf(model, sched, {z: 1.9 for z in "ABCDEFGH"}, _obs_from_truth(model, sched, truth), seed=2)
    assert all(v <= 2.0 for v in out["posterior"].values())


# ------------------------------------------------------------------ disruption / tanker
def test_tanker_formula(model):
    res = model.simulate(manual_baseline(model))
    plan = tanker_plan(res, model.meta, lifeline=0.6, capacity_l=10_000)
    for t in plan:
        ix = [i for i, z in enumerate(res.zone_of) if z == t["zone"]]
        d = sum(res.required_l[i] * max(0, 0.6 - res.satisfaction[i]) for i in ix)
        assert t["deficit_l"] == pytest.approx(round(d), abs=1)
        assert t["loads"] == math.ceil(d / 10_000)
    assert {t["zone"] for t in plan} >= {"G"}


def test_replan_freezes_completed_events(model):
    sched = [ValveWindow.from_dict(w) for w in
             Optimizer(model, cfg=OptimizeConfig(sim_budget=30)).run(manual_baseline(model))["schedule"]]
    now = 400
    out = replan(model, sched, {"V_G:open"}, Disruption("power_cut", now, 460), sim_budget=30)
    old = {w.valve: w for w in sched}
    for w in out["schedule"]:
        o = old[w["valve"]]
        if o.open_min <= now:
            assert w["open_min"] == o.open_min and w["turns"] == o.turns
        if o.close_min <= now:
            assert w["close_min"] == o.close_min
        if w["open_min"] != o.open_min:
            assert w["open_min"] >= now
    assert out["elapsed_s"] < 30
