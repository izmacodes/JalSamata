"""Domain services: glue between persistence and the engineering modules."""
from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
from sqlmodel import Session, select

from .calibration import run_enkf
from .config import settings
from .db import engine
from .disruption import replan, tanker_plan
from .equity import result_metrics
from .hub import hub
from .hydraulics.simulator import Disruption as SimDisruption
from .hydraulics.simulator import HydraulicModel, ValveWindow
from .models import (AppState, CalibrationRun, Disruption, Network, Node, Report, Reporter, Route,
                     RouteStep, Schedule, ScheduleEvent, TankerTask, Valve, Valveman, Zone, utcnow)
from .optimizer.heuristic import OptimizeConfig, Optimizer, manual_baseline
from .routing import Event, events_from_schedule, solve_routes
from .security import audit
from .trust import ReportIn, assess, reputation_updates

IST = ZoneInfo("Asia/Kolkata")

# ---------------------------------------------------------------- app state / clock


def get_app_state(s: Session) -> dict:
    row = s.get(AppState, "demo")
    if row is None:
        row = AppState(key="demo", value={"service_date": datetime.now(IST).date().isoformat(),
                                          "now_min": 330, "network_id": None})
        s.add(row)
        s.commit()
    return dict(row.value)


def set_app_state(s: Session, **kw) -> dict:
    row = s.get(AppState, "demo")
    v = dict(row.value) if row else {}
    v.update(kw)
    if row is None:
        row = AppState(key="demo", value=v)
    else:
        row.value = v
    s.add(row)
    s.commit()
    return v


def service_now_min(s: Session) -> float:
    """Demo mode uses a controllable service clock; otherwise local (IST) wall time."""
    if settings.demo_mode:
        return float(get_app_state(s)["now_min"])
    n = datetime.now(IST)
    return n.hour * 60 + n.minute + n.second / 60


def service_date(s: Session) -> str:
    if settings.demo_mode:
        return get_app_state(s)["service_date"]
    return datetime.now(IST).date().isoformat()


# ---------------------------------------------------------------- model registry

_models: dict[int, HydraulicModel] = {}
_models_lock = threading.Lock()


def model_for(s: Session, network_id: int) -> HydraulicModel:
    with _models_lock:
        if network_id not in _models:
            net = s.get(Network, network_id)
            if net is None:
                raise LookupError(f"network {network_id} not found")
            _models[network_id] = HydraulicModel.from_files(net.inp_path, net.zones_path)
        return _models[network_id]


def worker_model(s: Session, network_id: int) -> HydraulicModel:
    return model_for(s, network_id).clone()


def register_network(s: Session, name: str, inp: Path, zones: Path, synthetic: bool) -> Network:
    model = HydraulicModel.from_files(inp, zones)  # validates before anything is stored
    net = Network(name=name, inp_path=str(inp), zones_path=str(zones), synthetic=synthetic)
    s.add(net)
    s.flush()
    meta = model.meta
    for code, z in meta["zones"].items():
        s.add(Zone(network_id=net.id, code=code, name=z["name"], valve_code=z["valve"],
                   multiplier_sd=settings.enkf_prior_sd))
    for code, n in meta["nodes"].items():
        node = model.wn.get_node(code)
        lon, lat = node.coordinates
        s.add(Node(network_id=net.id, code=code, zone_code=n["zone"], street_code=n["street_code"],
                   street_name=n["street_name"], population=n["population"], required_l=n["required_l"],
                   elevation=float(node.elevation), lon=lon, lat=lat))
    for code, v in meta["valves"].items():
        s.add(Valve(network_id=net.id, code=code, zone_code=v["zone"], full_turns=v["full_turns"],
                    landmark=v["landmark"], lon=v["lonlat"][0], lat=v["lonlat"][1]))
    s.commit()
    s.refresh(net)
    with _models_lock:
        _models[net.id] = model
    return net


# ---------------------------------------------------------------- queries


def multipliers(s: Session, network_id: int) -> dict[str, float]:
    return {z.code: z.demand_multiplier for z in s.exec(select(Zone).where(Zone.network_id == network_id))}


def active_schedule(s: Session, network_id: int, date: str | None = None) -> Schedule | None:
    date = date or service_date(s)
    return s.exec(select(Schedule).where(Schedule.network_id == network_id, Schedule.service_date == date,
                                         Schedule.status == "active").order_by(Schedule.id.desc())).first()


def manual_schedule(s: Session, network_id: int, date: str | None = None) -> Schedule | None:
    date = date or service_date(s)
    return s.exec(select(Schedule).where(Schedule.network_id == network_id, Schedule.service_date == date,
                                         Schedule.kind == "manual").order_by(Schedule.id)).first()


def sim_disruptions(s: Session, network_id: int, date: str | None = None) -> list[SimDisruption]:
    date = date or service_date(s)
    rows = s.exec(select(Disruption).where(Disruption.network_id == network_id, Disruption.service_date == date,
                                           Disruption.status == "active").order_by(Disruption.id))
    return [SimDisruption(d.kind, d.start_min, d.end_min, d.pipe, d.factor) for d in rows]


def windows_of(sched: Schedule) -> list[ValveWindow]:
    return [ValveWindow.from_dict(w) for w in sched.windows]


def executed_windows(s: Session, sched: Schedule) -> list[ValveWindow]:
    """Schedule as executed in the field: a window whose OPEN could not be done is dropped."""
    failed = {e.valve_code for e in s.exec(select(ScheduleEvent).where(
        ScheduleEvent.schedule_id == sched.id, ScheduleEvent.status == "cant_do",
        ScheduleEvent.event_key.endswith(":open")))}
    return [w for w in windows_of(sched) if w.valve not in failed]


# ---------------------------------------------------------------- simulation cache

_sim_cache: dict[str, dict] = {}


def simulate_cached(model: HydraulicModel, windows: list[ValveWindow], mult: dict, disr: list) -> tuple:
    key = hashlib.sha1(json.dumps([str(model.inp_path), [w.as_dict() for w in windows], sorted(mult.items()),
                                   [d.__dict__ for d in disr]], sort_keys=True).encode()).hexdigest()
    if key not in _sim_cache:
        if len(_sim_cache) > 64:
            _sim_cache.clear()
        res = model.simulate(windows, mult, disr)
        _sim_cache[key] = {"res": res, "metrics": result_metrics(res)}
    c = _sim_cache[key]
    return c["res"], c["metrics"]


# ---------------------------------------------------------------- schedules / routes


def create_schedule(s: Session, network_id: int, windows: list[dict], kind: str, method: str,
                    metrics: dict, actor: str, parent_id: int | None = None, detail: dict | None = None,
                    date: str | None = None) -> Schedule:
    sch = Schedule(network_id=network_id, service_date=date or service_date(s), kind=kind, method=method,
                   windows=windows, metrics=metrics, created_by=actor, parent_id=parent_id,
                   detail=detail or {})
    s.add(sch)
    s.commit()
    s.refresh(sch)
    return sch


def activate_schedule(s: Session, sched: Schedule, actor: str, reason: str = "activated") -> dict:
    """Make ``sched`` the live plan: carry over completed events, build routes, notify valvemen."""
    model = model_for(s, sched.network_id)
    prev = active_schedule(s, sched.network_id, sched.service_date)
    prev_events: dict[str, ScheduleEvent] = {}
    prev_routes: dict[int, Route] = {}
    if prev is not None and prev.id != sched.id:
        for e in s.exec(select(ScheduleEvent).where(ScheduleEvent.schedule_id == prev.id)):
            prev_events[e.event_key] = e
        for r in s.exec(select(Route).where(Route.schedule_id == prev.id)):
            prev_routes[r.valveman_id] = r
        prev.status = "superseded"
        s.add(prev)
    sched.status = "active"
    s.add(sched)
    s.flush()

    evs = events_from_schedule(windows_of(sched), model.valves)
    ev_rows: dict[str, ScheduleEvent] = {}
    for e in evs:
        key = f"{e.valve}:{'close' if e.action == 'CLOSE' else 'open'}"
        row = ScheduleEvent(schedule_id=sched.id, event_key=key, valve_code=e.valve, action=e.action,
                            turns=e.turns, target_min=e.time_min)
        old = prev_events.get(key)
        if old is not None and old.status != "pending":  # completed events are frozen, never modified
            row.status, row.reason = old.status, old.reason
            row.completed_at, row.completed_min = old.completed_at, old.completed_min
            row.target_min, row.turns, row.action = old.target_min, old.turns, old.action
        s.add(row)
        ev_rows[key] = row
    s.flush()

    vms = list(s.exec(select(Valveman).where(Valveman.network_id == sched.network_id).order_by(Valveman.id)))
    pending = [r for r in ev_rows.values() if r.status == "pending"]
    route_events = [Event(str(r.id), r.valve_code, r.target_min, r.action, r.turns,
                          tuple(model.valves[r.valve_code]["lonlat"])) for r in pending]
    ops = [{"id": vm.id, "mode": vm.mode, "shift_start_min": vm.shift_start_min,
            "shift_end_min": vm.shift_end_min} for vm in vms]
    sol = solve_routes(route_events, ops, tuple(model.meta["depot"]["lonlat"]), time_limit_s=2.0)
    by_id = {str(r.id): r for r in pending}
    notices = []
    for rt in sol["routes"]:
        vm_id = rt["operator"]
        old_route = prev_routes.get(vm_id)
        version = (old_route.version + 1) if old_route else 1
        old_steps = {}
        if old_route:
            for st in s.exec(select(RouteStep).where(RouteStep.route_id == old_route.id)):
                ev = s.get(ScheduleEvent, st.event_id)
                old_steps[ev.event_key] = (st, ev)
        route = Route(schedule_id=sched.id, valveman_id=vm_id, version=version, distance_m=rt["distance_m"])
        s.add(route)
        s.flush()
        changes = []
        new_keys = set()
        for seq, step in enumerate(rt["steps"]):
            ev = by_id[step["event_id"]]
            new_keys.add(ev.event_key)
            s.add(RouteStep(route_id=route.id, event_id=ev.id, seq=seq, planned_min=step["planned_min"],
                            travel_m=step["travel_m"], travel_min=step["travel_min"]))
            if old_route:
                o = old_steps.get(ev.event_key)
                if o is None:
                    changes.append({"event": ev.event_key, "change": "added", "target_min": ev.target_min})
                elif abs(o[1].target_min - ev.target_min) > 0.1 or o[1].turns != ev.turns:
                    changes.append({"event": ev.event_key, "change": "retimed",
                                    "from_min": o[1].target_min, "to_min": ev.target_min,
                                    "from_turns": o[1].turns, "to_turns": ev.turns})
        if old_route:
            for key, (st, ev) in old_steps.items():
                if key not in new_keys and st.status == "pending":
                    changes.append({"event": key, "change": "removed_or_reassigned"})
        route.changes = changes
        s.add(route)
        notices.append({"valveman_id": vm_id, "version": version, "changes": changes})
    audit(s, actor, "schedule.activate", schedule_id=sched.id, reason=reason, unassigned=sol["unassigned"])
    s.commit()
    for n in notices:
        hub.publish(f"valveman:{n['valveman_id']}", {"type": "plan_updated", "reason": reason, **n})
    hub.publish("console", {"type": "schedule_activated", "schedule_id": sched.id, "reason": reason})
    return {"schedule_id": sched.id, "routes": notices, "unassigned": sol["unassigned"], "status": sol["status"]}


def route_payload(s: Session, vm: Valveman, sched: Schedule | None) -> dict:
    if sched is None:
        return {"valveman": _vm(vm), "route": None, "steps": []}
    route = s.exec(select(Route).where(Route.schedule_id == sched.id, Route.valveman_id == vm.id)).first()
    if route is None:
        return {"valveman": _vm(vm), "route": None, "steps": []}
    valves = {v.code: v for v in s.exec(select(Valve).where(Valve.network_id == sched.network_id))}
    zones = {z.code: z for z in s.exec(select(Zone).where(Zone.network_id == sched.network_id))}
    steps = []
    for st in s.exec(select(RouteStep).where(RouteStep.route_id == route.id).order_by(RouteStep.seq)):
        ev = s.get(ScheduleEvent, st.event_id)
        v = valves[ev.valve_code]
        steps.append({"id": st.id, "seq": st.seq, "event_key": ev.event_key, "valve": v.code,
                      "zone": v.zone_code, "zone_name": zones[v.zone_code].name, "landmark": v.landmark,
                      "lon": v.lon, "lat": v.lat, "action": ev.action, "turns": ev.turns,
                      "full_turns": v.full_turns, "target_min": ev.target_min, "planned_min": st.planned_min,
                      "travel_m": st.travel_m, "travel_min": st.travel_min, "status": st.status,
                      "reason": st.reason})
    return {"valveman": _vm(vm), "service_date": sched.service_date, "schedule_id": sched.id,
            "route": {"id": route.id, "version": route.version, "distance_m": route.distance_m,
                      "changes": route.changes, "created_at": route.created_at.isoformat()},
            "steps": steps, "tolerance_min": settings.tw_tolerance_min}


def _vm(vm: Valveman) -> dict:
    return {"id": vm.id, "name": vm.name, "mode": vm.mode}


def complete_step(s: Session, step: RouteStep, status: str, reason: str | None, client_op_id: str | None,
                  completed_at: datetime | None, actor: str) -> dict:
    if step.status != "pending":
        # idempotent replay of a queued offline operation
        return {"id": step.id, "status": step.status, "duplicate": True}
    ev = s.get(ScheduleEvent, step.event_id)
    now = service_now_min(s)
    step.status, step.reason, step.client_op_id = status, reason, client_op_id
    step.completed_at = completed_at or utcnow()
    ev.status, ev.reason, ev.completed_at, ev.completed_min = status, reason, step.completed_at, now
    s.add(step)
    s.add(ev)
    audit(s, actor, "route_step.complete", step_id=step.id, event=ev.event_key, status=status, reason=reason)
    s.commit()
    hub.publish("console", {"type": "step_completed", "step_id": step.id, "event": ev.event_key,
                            "status": status, "reason": reason})
    return {"id": step.id, "status": status, "duplicate": False}


# ---------------------------------------------------------------- reports


def today_reports(s: Session, network_id: int, date: str | None = None) -> list[Report]:
    date = date or service_date(s)
    return list(s.exec(select(Report).where(Report.network_id == network_id, Report.service_date == date)))


def reassess_reports(s: Session, network_id: int) -> dict:
    """Re-run trust assessment over today's reports; persist statuses; return zone observations."""
    sched = active_schedule(s, network_id)
    reports = today_reports(s, network_id)
    if not reports:
        return {}
    wins: dict[str, list[tuple[int, int]]] = {}
    if sched is not None:
        model = model_for(s, network_id)
        for w in executed_windows(s, sched):
            wins.setdefault(model.valves[w.valve]["zone"], []).append((w.open_min, w.close_min))
    reporters = {r.id: r for r in s.exec(select(Reporter).where(
        Reporter.id.in_({rep.reporter_id for rep in reports})))}
    ins = [ReportIn(r.id, r.reporter_id, r.zone_code, r.category, reporters[r.reporter_id].alpha,
                    reporters[r.reporter_id].beta, r.tap_time_min, r.submitted_min) for r in reports]
    assessed, obs = assess(ins, wins)
    by_id = {r.id: r for r in reports}
    for a in assessed:
        rep = by_id[a.id]
        rep.status, rep.weight, rep.reasons = a.status, round(a.weight, 4), a.reasons
        s.add(rep)
    s.commit()
    return obs


def submit_report(s: Session, network_id: int, node: Node, reporter: Reporter, category: str,
                  tap_time_min: int | None, channel: str, synthetic: bool = False) -> tuple[Report, bool]:
    date = service_date(s)
    existing = s.exec(select(Report).where(Report.reporter_id == reporter.id, Report.street_code == node.street_code,
                                           Report.service_date == date)).first()
    if existing is not None:
        return existing, True
    rep = Report(reporter_id=reporter.id, network_id=network_id, street_code=node.street_code,
                 node_code=node.code, zone_code=node.zone_code, service_date=date, category=category,
                 tap_time_min=tap_time_min, submitted_min=int(service_now_min(s)), channel=channel,
                 synthetic=synthetic)
    s.add(rep)
    s.commit()
    s.refresh(rep)
    return rep, False


def report_counts(s: Session, street_code: str, date: str) -> dict:
    rows = s.exec(select(Report).where(Report.street_code == street_code, Report.service_date == date))
    c = {"water_came": 0, "low_pressure": 0, "no_water": 0}
    for r in rows:
        c[r.category] = c.get(r.category, 0) + 1
    c["total"] = sum(c.values())
    return c


# ---------------------------------------------------------------- jobs


def job_optimize(network_id: int, actor: str, sim_budget: int | None, base_schedule_id: int | None,
                 method: str = "heuristic"):
    if method == "bayesian":
        return _job_optimize_bo(network_id, actor, sim_budget)

    def run(progress):
        with Session(engine) as s:
            model = worker_model(s, network_id)
            base = s.get(Schedule, base_schedule_id) if base_schedule_id else manual_schedule(s, network_id)
            if base is None:
                raise ValueError("no base schedule for today")
            n_ops = len(list(s.exec(select(Valveman).where(Valveman.network_id == network_id)))) or 1
            cfg = OptimizeConfig(n_operators=n_ops)
            if sim_budget:
                cfg.sim_budget = sim_budget
            mult = multipliers(s, network_id)
            out = Optimizer(model, mult, sim_disruptions(s, network_id), cfg, progress).run(windows_of(base))
            sch = create_schedule(s, network_id, out["schedule"], "optimized", out["method"], out["metrics"],
                                  actor, parent_id=base.id,
                                  detail={k: out[k] for k in ("objective", "baseline_metrics", "zone_disadvantage",
                                                              "n_simulations", "elapsed_s", "converged", "history")}
                                  | {"multipliers": mult})
            audit(s, actor, "schedule.optimize", schedule_id=sch.id, elapsed_s=out["elapsed_s"],
                  sims=out["n_simulations"])
            s.commit()
            return {"schedule_id": sch.id, "metrics": out["metrics"], "baseline_metrics": out["baseline_metrics"],
                    "elapsed_s": out["elapsed_s"], "n_simulations": out["n_simulations"],
                    "converged": out["converged"]}
    return run


def _job_optimize_bo(network_id: int, actor: str, sim_budget: int | None):
    """Opt-in: Bayesian optimization (GP-EI) on the shared harness. Outperformed the
    live heuristic on the synthetic demo ward at equal budget (docs/results)."""
    def run(progress):
        import time as _t
        from .optimizer.benchmarks import Harness, bayesian_optimization
        with Session(engine) as s:
            model = worker_model(s, network_id)
            base = manual_schedule(s, network_id)
            n_ops = len(list(s.exec(select(Valveman).where(Valveman.network_id == network_id)))) or 1
            mult = multipliers(s, network_id)
            h = Harness(model, n_operators=n_ops, budget=sim_budget or settings.optimizer_sim_budget,
                        multipliers=mult, disruptions=sim_disruptions(s, network_id))
            orig = h._log

            def log(f):
                orig(f)
                if h.n % 10 == 0:
                    progress({"label": f"BO eval {h.n}", "objective": round(h.trace[-1], 5), "sims": h.n,
                              "jain_w": 0, "mean_s": 0, "min_s": 0})
            h._log = log
            t0 = _t.perf_counter()
            bayesian_optimization(h, seed=0)
            f, sched, res = h.best
            if sched is None:
                raise ValueError("Bayesian optimization found no route-feasible schedule")
            base_res = model.simulate(windows_of(base), mult, sim_disruptions(s, network_id))
            mt = result_metrics(res)
            out = create_schedule(s, network_id, [w.as_dict() for w in sched], "optimized",
                                  "bayesian-optimization (GP-EI)", mt, actor, parent_id=base.id,
                                  detail={"objective": round(float(f), 5), "n_simulations": h.n,
                                          "elapsed_s": round(_t.perf_counter() - t0, 2),
                                          "baseline_metrics": result_metrics(base_res), "multipliers": mult})
            audit(s, actor, "schedule.optimize", schedule_id=out.id, method="bayesian", sims=h.n)
            s.commit()
            return {"schedule_id": out.id, "metrics": mt, "baseline_metrics": result_metrics(base_res),
                    "elapsed_s": round(_t.perf_counter() - t0, 2), "n_simulations": h.n, "converged": False,
                    "method": "bayesian-optimization (GP-EI)"}
    return run


def job_calibrate(network_id: int, actor: str):
    def run(progress):
        with Session(engine) as s:
            sched = active_schedule(s, network_id)
            if sched is None:
                raise ValueError("no active schedule today: nothing to compare reports against")
            obs = reassess_reports(s, network_id)
            model = worker_model(s, network_id)
            zones = {z.code: z for z in s.exec(select(Zone).where(Zone.network_id == network_id))}
            prior = {c: z.demand_multiplier for c, z in zones.items()}
            prior_sd = {c: z.multiplier_sd for c, z in zones.items()}
            out = run_enkf(model, executed_windows(s, sched), prior, obs, sim_disruptions(s, network_id),
                           prior_sd=prior_sd, progress=progress)
            reports = today_reports(s, network_id)
            run_row = CalibrationRun(network_id=network_id, service_date=sched.service_date, schedule_id=sched.id,
                                     status=out["status"], n_reports=len(reports), prior=out["prior"],
                                     posterior=out["posterior"], result=out, created_by=actor)
            if out["status"] == "ok":
                for c, z in zones.items():
                    z.demand_multiplier = out["posterior"][c]
                    z.multiplier_sd = out["posterior_sd"][c]
                    s.add(z)
                run_row.applied = True
                # reputation update against zone consensus
                reporters = {r.id: r for r in s.exec(select(Reporter))}
                ins = [ReportIn(r.id, r.reporter_id, r.zone_code, r.category) for r in reports
                       if r.status != "rejected"]
                for rid, (da, db) in reputation_updates(ins, obs).items():
                    rp = reporters[rid]
                    rp.alpha += da
                    rp.beta += db
                    s.add(rp)
            s.add(run_row)
            audit(s, actor, "calibration.run", status=out["status"], posterior=out.get("posterior"))
            s.commit()
            s.refresh(run_row)
            hub.publish("console", {"type": "calibration_done", "run_id": run_row.id})
            return {"calibration_run_id": run_row.id, **out}
    return run


def job_disruption(network_id: int, disruption_id: int, actor: str):
    def run(progress):
        with Session(engine) as s:
            d = s.get(Disruption, disruption_id)
            sched = active_schedule(s, network_id)
            if sched is None:
                raise ValueError("no active schedule to re-plan")
            model = worker_model(s, network_id)
            prior_d = [x for x in s.exec(select(Disruption).where(
                Disruption.network_id == network_id, Disruption.service_date == d.service_date,
                Disruption.status == "active", Disruption.id != d.id))]
            completed = {e.event_key for e in s.exec(select(ScheduleEvent).where(
                ScheduleEvent.schedule_id == sched.id, ScheduleEvent.status != "pending"))}
            n_ops = len(list(s.exec(select(Valveman).where(Valveman.network_id == network_id)))) or 1
            # a valve whose OPEN failed ("can't do") stays closed in the re-plan
            out = replan(model, executed_windows(s, sched), completed, SimDisruption(d.kind, d.start_min, d.end_min, d.pipe, d.factor),
                         multipliers(s, network_id),
                         [SimDisruption(x.kind, x.start_min, x.end_min, x.pipe, x.factor) for x in prior_d],
                         n_operators=n_ops, progress=progress)
            new = create_schedule(s, network_id, out["schedule"], "replanned", "physics-heuristic+local-search",
                                  out["metrics_replanned"], actor, parent_id=sched.id,
                                  detail={"disruption_id": d.id, "changed_windows": out["changed_windows"]},
                                  date=sched.service_date)
            act = activate_schedule(s, new, actor, reason=f"{d.kind} at {fmt_min(d.start_min)}")
            d.schedule_id, d.result = new.id, {k: v for k, v in out.items() if k != "schedule"}
            s.add(d)
            for t in out["tankers"]:
                s.add(TankerTask(network_id=network_id, service_date=d.service_date, disruption_id=d.id,
                                 zone_code=t["zone"], deficit_l=t["deficit_l"], loads=t["loads"],
                                 drop_node=t["drop_node"], drop_street=t["drop_street"],
                                 lon=t["drop_lonlat"][0], lat=t["drop_lonlat"][1],
                                 affected_population=t["affected_population"]))
            audit(s, actor, "disruption.replan", disruption_id=d.id, schedule_id=new.id,
                  elapsed_s=out["elapsed_s"], tankers=len(out["tankers"]))
            s.commit()
            hub.publish("console", {"type": "disruption_replanned", "disruption_id": d.id})
            return {"disruption_id": d.id, "schedule_id": new.id, "routes": act["routes"],
                    **{k: v for k, v in out.items() if k != "schedule"}}
    return run


def current_tankers_preview(s: Session, network_id: int) -> list[dict]:
    """Deficit estimate for the current live plan (without a new disruption)."""
    sched = active_schedule(s, network_id)
    if sched is None:
        return []
    model = model_for(s, network_id)
    res, _ = simulate_cached(model, executed_windows(s, sched), multipliers(s, network_id),
                             sim_disruptions(s, network_id))
    return tanker_plan(res, model.meta)


def fmt_min(m: float) -> str:
    m = int(round(m))
    return f"{m // 60:02d}:{m % 60:02d}"


def node_series(res, step_min: int = 15) -> dict:
    idx = [i for i, t in enumerate(res.times_min) if int(t) % step_min == 0]
    return {"times_min": [float(res.times_min[i]) for i in idx],
            "cum_s": np.round(res.cum_satisfaction[idx], 3).tolist(),
            "pressure_m": np.round(res.pressure_m[idx], 1).tolist()}
