"""Engineer-facing API: auth, networks, schedules, jobs, calibration, disruptions, tankers."""
from __future__ import annotations

import json
import shutil
import tempfile
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from .. import services as sv
from ..config import DATA_DIR, settings
from ..db import get_session
from ..hub import submit_job
from ..hydraulics.simulator import NetworkError
from ..models import (AuditLog, CalibrationRun, Disruption, Job, Network, Node, Report, Reporter, Schedule,
                      ScheduleEvent, TankerTask, User, Valve, Valveman, Zone, utcnow)
from ..security import (Principal, audit, client_ip, create_token, limiter, require_engineer, verify_password)

router = APIRouter()


# ------------------------------------------------------------------ auth
class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


@router.post("/auth/login", tags=["auth"])
def login(body: LoginIn, request: Request, s: Session = Depends(get_session)):
    limiter.check(f"login:{client_ip(request)}", 10)
    u = s.exec(select(User).where(User.username == body.username)).first()
    if u is None or not verify_password(body.password, u.password_hash):
        raise HTTPException(401, "invalid username or password")
    audit(s, u.username, "auth.login", role=u.role)
    s.commit()
    return {"access_token": create_token(u.username, u.role, u.valveman_id), "token_type": "bearer",
            "role": u.role, "valveman_id": u.valveman_id, "username": u.username}


# ------------------------------------------------------------------ networks
@router.get("/networks", tags=["networks"])
def list_networks(s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    out = []
    for n in s.exec(select(Network).order_by(Network.id)):
        info = _net_info(sv.model_for(s, n.id).meta)
        out.append({"id": n.id, "name": n.name, "synthetic": n.synthetic, "created_at": n.created_at,
                    "data_class": info["data_class"], "area": info["area"]})
    return out


def _net_info(meta: dict) -> dict:
    """Data provenance for the UI: what is real, what is synthetic or inferred."""
    cls = meta.get("data_class") or ("synthetic" if meta.get("synthetic", True) else "imported")
    return {"data_class": cls, "area": meta.get("area"), "provenance": meta.get("provenance"),
            "summary": meta.get("summary")}


@router.post("/networks", tags=["networks"], status_code=201)
def upload_network(name: str = Form(..., max_length=120), inp: UploadFile = File(...),
                   zones: UploadFile = File(...), s: Session = Depends(get_session),
                   p: Principal = Depends(require_engineer)):
    """Import an EPANET .inp network with its zone-assignment JSON (validated before storage)."""
    tmp = Path(tempfile.mkdtemp(dir=DATA_DIR))
    inp_path, zones_path = tmp / "network.inp", tmp / "zones.json"
    for up, dst, limit in ((inp, inp_path, 20_000_000), (zones, zones_path, 5_000_000)):
        data = up.file.read(limit + 1)
        if len(data) > limit:
            raise HTTPException(413, f"{up.filename} too large")
        dst.write_bytes(data)
    try:
        json.loads(zones_path.read_text())
        net = sv.register_network(s, name, inp_path, zones_path, synthetic=False)
    except (NetworkError, ValueError, KeyError) as exc:
        shutil.rmtree(tmp, ignore_errors=True)
        raise HTTPException(422, f"invalid network: {exc}")
    audit(s, p.sub, "network.import", network_id=net.id, name=name)
    s.commit()
    return {"id": net.id, "name": net.name}


@router.get("/networks/{network_id}/state", tags=["networks"])
def network_state(network_id: int, s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    net = s.get(Network, network_id)
    if net is None:
        raise HTTPException(404, "network not found")
    model = sv.model_for(s, network_id)
    app = sv.get_app_state(s)
    zones = list(s.exec(select(Zone).where(Zone.network_id == network_id).order_by(Zone.code)))
    nodes = list(s.exec(select(Node).where(Node.network_id == network_id)))
    valves = list(s.exec(select(Valve).where(Valve.network_id == network_id).order_by(Valve.code)))
    mult = {z.code: z.demand_multiplier for z in zones}
    disr = sv.sim_disruptions(s, network_id)
    manual = sv.manual_schedule(s, network_id)
    active = sv.active_schedule(s, network_id)

    def sim_block(sched: Schedule | None, executed: bool):
        if sched is None:
            return None
        wins = sv.executed_windows(s, sched) if executed else sv.windows_of(sched)
        res, mt = sv.simulate_cached(model, wins, mult, disr)
        node_s = {nid: round(float(v), 4) for nid, v in zip(res.node_ids, res.satisfaction)}
        return {"schedule_id": sched.id, "kind": sched.kind, "method": sched.method, "status": sched.status,
                "windows": sched.windows, "metrics": mt, "node_s": node_s,
                "timeline": sv.node_series(res), "node_order": res.node_ids}

    pipes = []
    trunk = set(model.meta.get("trunk_links", []))
    for name, link in model.wn.links():
        a, b = link.start_node.coordinates, link.end_node.coordinates
        verts = [list(v) for v in getattr(link, "vertices", None) or []]
        pipes.append({"id": name, "type": link.link_type, "from": link.start_node_name,
                      "to": link.end_node_name, "coords": [list(a), *verts, list(b)],
                      "diameter_mm": round(link.diameter * 1000),
                      "trunk": name in trunk or name.startswith("PT_")})
    events = []
    on_time = done = 0
    if active is not None:
        for e in s.exec(select(ScheduleEvent).where(ScheduleEvent.schedule_id == active.id)
                        .order_by(ScheduleEvent.target_min)):
            events.append({"id": e.id, "key": e.event_key, "valve": e.valve_code, "action": e.action,
                           "turns": e.turns, "target_min": e.target_min, "status": e.status,
                           "reason": e.reason, "completed_min": e.completed_min})
            if e.status == "done":
                done += 1
                if e.completed_min is not None and abs(e.completed_min - e.target_min) <= settings.tw_tolerance_min:
                    on_time += 1
    return {
        "network": {"id": net.id, "name": net.name, "synthetic": net.synthetic, **_net_info(model.meta)},
        "service_date": sv.service_date(s), "now_min": sv.service_now_min(s), "demo_mode": settings.demo_mode,
        "source": model.meta["source"], "depot": model.meta["depot"],
        "zones": [{"code": z.code, "name": z.name, "valve": z.valve_code, "multiplier": round(z.demand_multiplier, 4),
                   "multiplier_sd": round(z.multiplier_sd, 4)} for z in zones],
        "nodes": [{"code": n.code, "zone": n.zone_code, "street_code": n.street_code, "street_name": n.street_name,
                   "population": n.population, "required_l": n.required_l, "elevation": round(n.elevation, 2),
                   "lon": n.lon, "lat": n.lat} for n in nodes],
        "valves": [{"code": v.code, "zone": v.zone_code, "full_turns": v.full_turns, "landmark": v.landmark,
                    "lon": v.lon, "lat": v.lat} for v in valves],
        "pipes": pipes,
        "manual": sim_block(manual, executed=False),
        "active": sim_block(active, executed=True),
        "events": events,
        "events_summary": {"total": len(events), "done": done, "on_time": on_time,
                           "cant_do": sum(1 for e in events if e["status"] == "cant_do")},
        "disruptions": [{"kind": d.kind, "start_min": d.start_min, "end_min": d.end_min, "pipe": d.pipe,
                         "factor": d.factor} for d in disr],
        "assumptions": {"lpcd": settings.lpcd, "tau": settings.tau, "mu": settings.mu,
                        "pdd_required_pressure_m": settings.pdd_required_pressure_m,
                        "lifeline_s": settings.lifeline_s, "tanker_capacity_l": settings.tanker_capacity_l},
    }


@router.get("/networks/{network_id}/profile", tags=["networks"])
def network_profile(network_id: int, node: str, plan: Literal["active", "manual"] = "active",
                    s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    """Ground and hydraulic-grade profile along the shortest pipe path from the source to ``node``,
    for every 15-minute step of the selected plan's simulated day."""
    import networkx as nx
    import numpy as np

    if s.get(Network, network_id) is None:
        raise HTTPException(404, "network not found")
    model = sv.model_for(s, network_id)
    wn = model.wn
    if node not in wn.junction_name_list:
        raise HTTPException(404, "unknown node")
    g = nx.Graph()
    for name, link in wn.links():
        g.add_edge(link.start_node_name, link.end_node_name, w=getattr(link, "length", 0.0) or 0.0, link=name)
    start = model.meta["depot"]["node"]
    try:
        path = nx.shortest_path(g, start, node, weight="w")
    except nx.NetworkXNoPath:
        raise HTTPException(422, "node not connected to the source")
    sched = sv.active_schedule(s, network_id) if plan == "active" else sv.manual_schedule(s, network_id)
    if sched is None:
        raise HTTPException(404, "no schedule")
    wins = sv.executed_windows(s, sched) if plan == "active" else sv.windows_of(sched)
    res, _m = sv.simulate_cached(model, wins, sv.multipliers(s, network_id), sv.sim_disruptions(s, network_id))
    step = [i for i, t in enumerate(res.times_min) if int(t) % 15 == 0]
    col = {n: ("d", i) for i, n in enumerate(res.node_ids)} | {n: ("a", i) for i, n in enumerate(res.aux_ids)}
    pts, dist = [], 0.0
    for k, n in enumerate(path):
        if k:
            dist += g.edges[path[k - 1], n]["w"]
        jn = wn.get_node(n)
        kind, i = col[n]
        pr = (res.pressure_m if kind == "d" else res.aux_pressure_m)[step, i]
        pts.append({"id": n, "dist_m": round(dist, 1), "ground_m": round(float(jn.elevation), 2),
                    "zone": model.meta["nodes"].get(n, {}).get("zone"),
                    "via": g.edges[path[k - 1], n]["link"] if k else None,
                    "pressure_m": np.round(pr, 2).tolist()})
    return {"node": node, "plan": plan, "schedule_id": sched.id, "times_min": [float(res.times_min[i]) for i in step],
            "required_pressure_m": settings.pdd_required_pressure_m, "path": pts,
            "source_head_m": model.meta["source"].get("esr_head_m")}


# ------------------------------------------------------------------ schedules
class OptimizeIn(BaseModel):
    network_id: int
    base_schedule_id: Optional[int] = None
    sim_budget: Optional[int] = Field(default=None, ge=10, le=2000)
    method: Literal["heuristic", "bayesian"] = "heuristic"


@router.post("/schedules/optimize", tags=["schedules"], status_code=202)
def optimize(body: OptimizeIn, s: Session = Depends(get_session), p: Principal = Depends(require_engineer)):
    if s.get(Network, body.network_id) is None:
        raise HTTPException(404, "network not found")
    if body.method == "bayesian" and sv.sim_disruptions(s, body.network_id):
        raise HTTPException(409, "Bayesian optimization does not support re-planning around disruptions; "
                                 "use the heuristic")
    jid = submit_job("optimize", p.sub, sv.job_optimize(body.network_id, p.sub, body.sim_budget,
                                                        body.base_schedule_id, body.method))
    return {"job_id": jid}


@router.get("/schedules", tags=["schedules"])
def list_schedules(network_id: int, s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    rows = s.exec(select(Schedule).where(Schedule.network_id == network_id,
                                         Schedule.service_date == sv.service_date(s)).order_by(Schedule.id.desc()))
    return [_sched(r) for r in rows]


@router.get("/schedules/{schedule_id}", tags=["schedules"])
def get_schedule(schedule_id: int, s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    r = s.get(Schedule, schedule_id)
    if r is None:
        raise HTTPException(404, "schedule not found")
    return _sched(r) | {"detail": r.detail}


@router.post("/schedules/{schedule_id}/activate", tags=["schedules"])
def activate(schedule_id: int, s: Session = Depends(get_session), p: Principal = Depends(require_engineer)):
    r = s.get(Schedule, schedule_id)
    if r is None:
        raise HTTPException(404, "schedule not found")
    if r.service_date != sv.service_date(s):
        raise HTTPException(409, "schedule is not for the current service date")
    return sv.activate_schedule(s, r, p.sub, reason=f"{r.kind} schedule #{r.id} activated")


def _sched(r: Schedule) -> dict:
    return {"id": r.id, "kind": r.kind, "status": r.status, "method": r.method, "service_date": r.service_date,
            "windows": r.windows, "metrics": r.metrics, "parent_id": r.parent_id, "created_at": r.created_at,
            "created_by": r.created_by}


# ------------------------------------------------------------------ jobs
@router.get("/jobs/{job_id}", tags=["jobs"])
def get_job(job_id: str, s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    j = s.get(Job, job_id)
    if j is None:
        raise HTTPException(404, "job not found")
    return {"id": j.id, "kind": j.kind, "status": j.status, "progress": j.progress[-20:], "result": j.result,
            "error": j.error, "created_at": j.created_at, "finished_at": j.finished_at}


# ------------------------------------------------------------------ reports (engineer view)
@router.get("/reports", tags=["reports"])
def list_reports(network_id: int, s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    sv.reassess_reports(s, network_id)
    reps = sv.today_reports(s, network_id)
    reporters = {r.id: r for r in s.exec(select(Reporter).where(Reporter.id.in_({x.reporter_id for x in reps})))}
    nodes = {n.code: n for n in s.exec(select(Node).where(Node.network_id == network_id))}
    out = []
    for r in sorted(reps, key=lambda x: -x.id):
        rp = reporters[r.reporter_id]
        n = nodes[r.node_code]
        out.append({"id": r.id, "street_code": r.street_code, "street_name": n.street_name, "zone": r.zone_code,
                    "node": r.node_code, "lon": n.lon, "lat": n.lat, "category": r.category,
                    "tap_time_min": r.tap_time_min, "channel": r.channel, "status": r.status,
                    "weight": r.weight, "reasons": r.reasons, "synthetic": r.synthetic,
                    "reporter_trust": round(rp.alpha / (rp.alpha + rp.beta), 3),
                    "created_at": r.created_at})
    summary: dict = {}
    for r in out:
        z = summary.setdefault(r["zone"], {"total": 0, "accepted": 0, "discounted": 0, "rejected": 0})
        z["total"] += 1
        z[r["status"]] = z.get(r["status"], 0) + 1
    return {"reports": out[:500], "total": len(out), "by_zone": summary}


# ------------------------------------------------------------------ calibration
class CalibIn(BaseModel):
    network_id: int


@router.post("/calibration/run", tags=["calibration"], status_code=202)
def calibrate(body: CalibIn, s: Session = Depends(get_session), p: Principal = Depends(require_engineer)):
    if s.get(Network, body.network_id) is None:
        raise HTTPException(404, "network not found")
    return {"job_id": submit_job("calibration", p.sub, sv.job_calibrate(body.network_id, p.sub))}


@router.get("/calibration/runs", tags=["calibration"])
def calibration_runs(network_id: int, s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    rows = s.exec(select(CalibrationRun).where(CalibrationRun.network_id == network_id)
                  .order_by(CalibrationRun.id.desc()).limit(20))
    return [{"id": r.id, "status": r.status, "n_reports": r.n_reports, "prior": r.prior, "posterior": r.posterior,
             "result": r.result, "applied": r.applied, "created_at": r.created_at, "created_by": r.created_by}
            for r in rows]


# ------------------------------------------------------------------ disruptions / tankers
class DisruptionIn(BaseModel):
    network_id: int
    kind: Literal["burst", "power_cut", "source_shortfall"]
    start_min: Optional[int] = Field(default=None, ge=0, le=1440)
    end_min: Optional[int] = Field(default=None, ge=0, le=1440)
    pipe: Optional[str] = Field(default=None, max_length=64)
    factor: float = Field(default=0.6, gt=0, le=1)


@router.post("/disruptions", tags=["disruptions"], status_code=202)
def create_disruption(body: DisruptionIn, s: Session = Depends(get_session), p: Principal = Depends(require_engineer)):
    model = sv.model_for(s, body.network_id)
    start = body.start_min if body.start_min is not None else int(sv.service_now_min(s))
    start = int(round(start / 5) * 5)
    if body.end_min is not None and body.end_min <= start:
        raise HTTPException(422, "end_min must be after start_min")
    if body.kind == "burst":
        if not body.pipe or body.pipe not in model.wn.pipe_name_list:
            raise HTTPException(422, "burst requires a valid pipe id")
    if sv.active_schedule(s, body.network_id) is None:
        raise HTTPException(409, "activate a schedule before injecting a disruption")
    d = Disruption(network_id=body.network_id, service_date=sv.service_date(s), kind=body.kind, start_min=start,
                   end_min=body.end_min, pipe=body.pipe if body.kind == "burst" else None,
                   factor=body.factor if body.kind == "source_shortfall" else 1.0, created_by=p.sub)
    s.add(d)
    audit(s, p.sub, "disruption.create", kind=body.kind, start_min=start, pipe=body.pipe)
    s.commit()
    s.refresh(d)
    jid = submit_job("disruption", p.sub, sv.job_disruption(body.network_id, d.id, p.sub))
    return {"job_id": jid, "disruption_id": d.id}


@router.get("/disruptions", tags=["disruptions"])
def list_disruptions(network_id: int, s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    rows = s.exec(select(Disruption).where(Disruption.network_id == network_id,
                                           Disruption.service_date == sv.service_date(s)).order_by(Disruption.id.desc()))
    return [{"id": d.id, "kind": d.kind, "start_min": d.start_min, "end_min": d.end_min, "pipe": d.pipe,
             "factor": d.factor, "status": d.status, "schedule_id": d.schedule_id, "result": d.result,
             "created_at": d.created_at} for d in rows]


@router.get("/tanker-tasks", tags=["tankers"])
def list_tankers(network_id: int, s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    rows = s.exec(select(TankerTask).where(TankerTask.network_id == network_id,
                                           TankerTask.service_date == sv.service_date(s)).order_by(TankerTask.id.desc()))
    zones = {z.code: z.name for z in s.exec(select(Zone).where(Zone.network_id == network_id))}
    return {"tasks": [{"id": t.id, "zone": t.zone_code, "zone_name": zones.get(t.zone_code), "deficit_l": t.deficit_l,
                       "loads": t.loads, "drop_node": t.drop_node, "drop_street": t.drop_street, "lon": t.lon,
                       "lat": t.lat, "affected_population": t.affected_population, "status": t.status,
                       "decided_by": t.decided_by, "decided_at": t.decided_at, "disruption_id": t.disruption_id,
                       "estimate": True} for t in rows],
            "preview": sv.current_tankers_preview(s, network_id),
            "note": "Deficits are estimates derived from the hydraulic simulation, not field measurements."}


class DecisionIn(BaseModel):
    decision: Literal["approve", "reject"]


@router.post("/tanker-tasks/{task_id}/decision", tags=["tankers"])
def decide_tanker(task_id: int, body: DecisionIn, s: Session = Depends(get_session),
                  p: Principal = Depends(require_engineer)):
    t = s.get(TankerTask, task_id)
    if t is None:
        raise HTTPException(404, "tanker task not found")
    if t.status != "recommended":
        raise HTTPException(409, f"task already {t.status}")
    t.status = "approved" if body.decision == "approve" else "rejected"
    t.decided_by, t.decided_at = p.sub, utcnow()
    s.add(t)
    audit(s, p.sub, f"tanker.{t.status}", task_id=t.id, zone=t.zone_code, loads=t.loads)
    s.commit()
    return {"id": t.id, "status": t.status,
            "note": "Approval records the decision. JalSamata does not contact tanker operators automatically."}


# ------------------------------------------------------------------ misc
@router.get("/valvemen", tags=["valveman"])
def list_valvemen(network_id: int, s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    sched = sv.active_schedule(s, network_id)
    out = []
    for vm in s.exec(select(Valveman).where(Valveman.network_id == network_id)):
        out.append(sv.route_payload(s, vm, sched))
    return out


@router.get("/audit", tags=["audit"])
def audit_log(limit: int = 50, s: Session = Depends(get_session), _: Principal = Depends(require_engineer)):
    rows = s.exec(select(AuditLog).order_by(AuditLog.id.desc()).limit(min(limit, 500)))
    return [{"ts": a.ts, "actor": a.actor, "action": a.action, "detail": a.detail} for a in rows]
