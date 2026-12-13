"""Valveman, resident, webhook, demo and WebSocket endpoints."""
from __future__ import annotations

import asyncio
import hmac
from datetime import datetime
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Form, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from .. import services as sv
from ..config import settings
from ..db import get_session
from ..hub import hub
from ..models import Network, Node, Report, Reporter, Route, RouteStep, Valveman
from ..security import (Principal, audit, client_ip, current_principal, decode_ws_token, hash_identity, limiter,
                        require_demo_mode, require_engineer)

router = APIRouter()
Category = Literal["water_came", "low_pressure", "no_water"]


# ------------------------------------------------------------------ valveman
def _authorize_vm(p: Principal, valveman_id: int) -> None:
    if p.role == "engineer":
        return
    if p.role == "valveman" and p.valveman_id == valveman_id:
        return
    raise HTTPException(403, "not allowed to access this route")


@router.get("/valveman/{valveman_id}/route", tags=["valveman"])
def valveman_route(valveman_id: int, s: Session = Depends(get_session), p: Principal = Depends(current_principal)):
    _authorize_vm(p, valveman_id)
    vm = s.get(Valveman, valveman_id)
    if vm is None:
        raise HTTPException(404, "valveman not found")
    return sv.route_payload(s, vm, sv.active_schedule(s, vm.network_id)) | {"now_min": sv.service_now_min(s)}


class CompleteIn(BaseModel):
    status: Literal["done", "cant_do"]
    reason: Optional[Literal["stuck", "blocked", "no_access", "other"]] = None
    client_op_id: Optional[str] = Field(default=None, max_length=64)
    completed_at: Optional[datetime] = None


@router.post("/route-steps/{step_id}/complete", tags=["valveman"])
def complete(step_id: int, body: CompleteIn, s: Session = Depends(get_session),
             p: Principal = Depends(current_principal)):
    step = s.get(RouteStep, step_id)
    if step is None:
        raise HTTPException(404, "route step not found")
    route = s.get(Route, step.route_id)
    _authorize_vm(p, route.valveman_id)
    if body.status == "cant_do" and body.reason is None:
        raise HTTPException(422, "a reason is required for can't do")
    if body.client_op_id:
        dup = s.exec(select(RouteStep).where(RouteStep.client_op_id == body.client_op_id)).first()
        if dup is not None:
            return {"id": dup.id, "status": dup.status, "duplicate": True}
    # An offline-queued operation may arrive after a re-plan superseded its route.
    # Field reality wins: apply it to the same event (valve + open/close) in the live plan.
    from ..models import Schedule, ScheduleEvent
    sched = s.get(Schedule, route.schedule_id)
    if sched.status != "active":
        old_ev = s.get(ScheduleEvent, step.event_id)
        live = sv.active_schedule(s, sched.network_id, sched.service_date)
        if live is not None:
            ev = s.exec(select(ScheduleEvent).where(ScheduleEvent.schedule_id == live.id,
                                                    ScheduleEvent.event_key == old_ev.event_key)).first()
            if ev is not None:
                live_step = s.exec(select(RouteStep).where(RouteStep.event_id == ev.id)).first()
                if live_step is not None:
                    out = sv.complete_step(s, live_step, body.status, body.reason, body.client_op_id,
                                           body.completed_at, p.sub)
                    return out | {"remapped_from_step": step_id}
    return sv.complete_step(s, step, body.status, body.reason, body.client_op_id, body.completed_at, p.sub)


# ------------------------------------------------------------------ resident (public, no account)
@router.get("/r/{street_code}/today", tags=["resident"])
def resident_today(street_code: str, s: Session = Depends(get_session)):
    node = s.exec(select(Node).where(Node.street_code == street_code.lower())).first()
    if node is None:
        raise HTTPException(404, "unknown street code")
    sched = sv.active_schedule(s, node.network_id)
    window = None
    if sched is not None:
        model = sv.model_for(s, node.network_id)
        valve = model.meta["zones"][node.zone_code]["valve"]
        for w in sv.windows_of(sched):
            if w.valve == valve:
                window = {"open_min": w.open_min, "close_min": w.close_min,
                          "open": sv.fmt_min(w.open_min), "close": sv.fmt_min(w.close_min)}
    date = sv.service_date(s)
    net = s.get(Network, node.network_id)
    return {"street_code": node.street_code, "street_name": node.street_name, "zone": node.zone_code,
            "service_date": date, "window": window, "counts": sv.report_counts(s, node.street_code, date),
            "synthetic_network": net.synthetic, "now_min": sv.service_now_min(s),
            "data_class": sv.model_for(s, node.network_id).meta.get("data_class",
                                                                     "synthetic" if net.synthetic else "imported")}


class ReportIn(BaseModel):
    street_code: str = Field(min_length=1, max_length=16)
    category: Category
    device_token: str = Field(min_length=16, max_length=128)
    tap_time_min: Optional[int] = Field(default=None, ge=0, le=1440)


def _reporter(s: Session, kind: str, raw: str) -> Reporter:
    h = hash_identity(kind, raw)
    col = Reporter.device_hash if kind == "device" else Reporter.phone_hash
    r = s.exec(select(Reporter).where(col == h)).first()
    if r is None:
        r = Reporter(**({"device_hash": h} if kind == "device" else {"phone_hash": h}),
                     alpha=settings.beta_prior_a, beta=settings.beta_prior_b)
        s.add(r)
        s.commit()
        s.refresh(r)
    return r


def _accept(s: Session, street_code: str, category: str, kind: str, identity: str, tap: Optional[int],
            channel: str) -> dict:
    node = s.exec(select(Node).where(Node.street_code == street_code.lower())).first()
    if node is None:
        raise HTTPException(404, "unknown street code")
    rep = _reporter(s, kind, identity)
    report, duplicate = sv.submit_report(s, node.network_id, node, rep, category, tap, channel)
    if not duplicate:
        sv.reassess_reports(s, node.network_id)
        s.refresh(report)
        hub.publish("console", {"type": "report", "id": report.id, "street_code": node.street_code,
                                "zone": node.zone_code, "category": category, "channel": channel,
                                "status": report.status, "lon": node.lon, "lat": node.lat})
    counts = sv.report_counts(s, node.street_code, report.service_date)
    return {"id": report.id, "duplicate": duplicate, "counted_once": True, "category": report.category,
            "counts": counts}


@router.post("/reports", tags=["resident"])
def post_report(body: ReportIn, request: Request, s: Session = Depends(get_session)):
    ip = client_ip(request)
    limiter.check(f"report-ip:{ip}", settings.report_rate_per_min * 5)
    limiter.check(f"report-dev:{hash_identity('device', body.device_token)}", settings.report_rate_per_min)
    return _accept(s, body.street_code, body.category, "device", body.device_token, body.tap_time_min, "web")


# ------------------------------------------------------------------ webhooks (SIMULATED integrations)
def _check_webhook(secret: Optional[str]) -> None:
    if not secret or not hmac.compare_digest(secret, settings.webhook_secret):
        raise HTTPException(401, "invalid webhook secret")


IVR_DIGITS = {"1": "water_came", "2": "low_pressure", "3": "no_water"}
WA_WORDS = {"1": "water_came", "came": "water_came", "yes": "water_came", "aaya": "water_came",
            "2": "low_pressure", "low": "low_pressure", "kam": "low_pressure",
            "3": "no_water", "no": "no_water", "nahi": "no_water", "none": "no_water"}


@router.post("/webhooks/ivr", tags=["webhooks"])
def ivr(request: Request, caller: str = Form(..., max_length=20), street_code: str = Form(..., max_length=16),
        digits: str = Form(..., max_length=2), x_webhook_secret: Optional[str] = Header(default=None),
        s: Session = Depends(get_session)):
    """Simulated IVR gateway callback (no telephony provider is connected)."""
    _check_webhook(x_webhook_secret)
    limiter.check(f"ivr:{hash_identity('phone', caller)}", settings.report_rate_per_min)
    cat = IVR_DIGITS.get(digits.strip())
    if cat is None:
        raise HTTPException(422, "digits must be 1, 2 or 3")
    return _accept(s, street_code, cat, "phone", caller, None, "ivr")


@router.post("/webhooks/whatsapp", tags=["webhooks"])
def whatsapp(request: Request, sender: str = Form(..., max_length=20), body: str = Form(..., max_length=160),
             x_webhook_secret: Optional[str] = Header(default=None), s: Session = Depends(get_session)):
    """Simulated WhatsApp callback. Message format: '<street_code> <1|2|3|came|low|no>'."""
    _check_webhook(x_webhook_secret)
    limiter.check(f"wa:{hash_identity('phone', sender)}", settings.report_rate_per_min)
    parts = body.strip().lower().split()
    if len(parts) < 2 or parts[1] not in WA_WORDS:
        raise HTTPException(422, "expected '<street_code> <1|2|3>'")
    return _accept(s, parts[0], WA_WORDS[parts[1]], "phone", sender, None, "whatsapp")


# ------------------------------------------------------------------ demo (explicit demo mode only)
demo = APIRouter(prefix="/demo", tags=["demo"], dependencies=[Depends(require_demo_mode)])


class InjectIn(BaseModel):
    network_id: int
    noise: float = Field(default=0.1, ge=0, le=0.5)
    per_street: int = Field(default=3, ge=1, le=10)
    seed: Optional[int] = None


@demo.post("/inject-reports")
def inject_reports(body: InjectIn, s: Session = Depends(get_session), p: Principal = Depends(require_engineer)):
    """Generate SYNTHETIC resident reports from the hidden demo 'truth' multipliers."""
    from ..synthetic import DEMO_TRUE_MULTIPLIERS, generate_reports
    sched = sv.active_schedule(s, body.network_id)
    if sched is None:
        raise HTTPException(409, "activate a schedule first")
    model = sv.model_for(s, body.network_id)
    state = sv.get_app_state(s)
    seed = body.seed if body.seed is not None else int(state.get("inject_seq", 0)) + 1
    reps = generate_reports(model.clone(), sv.executed_windows(s, sched), DEMO_TRUE_MULTIPLIERS, body.per_street,
                            body.noise, seed=seed, noise_seed=1, disruptions=sv.sim_disruptions(s, body.network_id))
    nodes = {n.code: n for n in s.exec(select(Node).where(Node.network_id == body.network_id))}
    added = dup = 0
    for r in reps:
        rp = s.exec(select(Reporter).where(Reporter.device_hash == hash_identity("device", r["device"]))).first()
        if rp is None:
            rp = Reporter(device_hash=hash_identity("device", r["device"]), synthetic=True)
            s.add(rp)
            s.commit()
            s.refresh(rp)
        _, d = sv.submit_report(s, body.network_id, nodes[r["node"]], rp, r["category"], r["tap_time_min"],
                                "synthetic", synthetic=True)
        dup += d
        added += not d
    sv.reassess_reports(s, body.network_id)
    sv.set_app_state(s, inject_seq=seed)
    audit(s, p.sub, "demo.inject_reports", added=added, noise=body.noise)
    s.commit()
    hub.publish("console", {"type": "reports_injected", "added": added})
    return {"added": added, "duplicates": dup, "noise": body.noise, "synthetic": True,
            "noisy_reports": sum(r["noisy"] for r in reps)}


class ClockIn(BaseModel):
    now_min: int = Field(ge=0, le=1440)


@demo.post("/clock")
def set_clock(body: ClockIn, s: Session = Depends(get_session), p: Principal = Depends(require_engineer)):
    v = sv.set_app_state(s, now_min=body.now_min)
    hub.publish("console", {"type": "clock", "now_min": body.now_min})
    return v


@demo.post("/complete-due-steps")
def complete_due(network_id: int, s: Session = Depends(get_session), p: Principal = Depends(require_engineer)):
    """Mark every pending step whose target time has passed as done (simulated field work)."""
    sched = sv.active_schedule(s, network_id)
    if sched is None:
        raise HTTPException(409, "no active schedule")
    now = sv.service_now_min(s)
    n = 0
    for route in s.exec(select(Route).where(Route.schedule_id == sched.id)):
        for st in s.exec(select(RouteStep).where(RouteStep.route_id == route.id, RouteStep.status == "pending")):
            from ..models import ScheduleEvent
            ev = s.get(ScheduleEvent, st.event_id)
            if ev.target_min <= now:
                sv.complete_step(s, st, "done", None, None, None, f"{p.sub} (demo)")
                # demo: record completion at target time (on time)
                ev = s.get(ScheduleEvent, st.event_id)
                ev.completed_min = ev.target_min
                s.add(ev)
                s.commit()
                n += 1
    return {"completed": n}


@demo.post("/reset")
def reset(s: Session = Depends(get_session), p: Principal = Depends(require_engineer)):
    from ..seed import reset_demo
    out = reset_demo(s)
    limiter.reset()
    hub.publish("console", {"type": "reset"})
    return out


# ------------------------------------------------------------------ websockets
async def _pump(ws: WebSocket, channel: str):
    await ws.accept()
    q = hub.subscribe(channel)
    try:
        while True:
            try:
                msg = await asyncio.wait_for(q.get(), timeout=20)
                await ws.send_json(msg)
            except asyncio.TimeoutError:
                await ws.send_json({"type": "ping"})
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        hub.unsubscribe(channel, q)


@router.websocket("/ws/jobs/{job_id}")
async def ws_job(ws: WebSocket, job_id: str, token: Optional[str] = None):
    p = decode_ws_token(token)
    if p is None or p.role != "engineer":
        await ws.close(code=4401)
        return
    await _pump(ws, f"job:{job_id}")


@router.websocket("/ws/console")
async def ws_console(ws: WebSocket, token: Optional[str] = None):
    p = decode_ws_token(token)
    if p is None or p.role != "engineer":
        await ws.close(code=4401)
        return
    await _pump(ws, "console")


@router.websocket("/ws/valveman/{valveman_id}")
async def ws_valveman(ws: WebSocket, valveman_id: int, token: Optional[str] = None):
    p = decode_ws_token(token)
    if p is None or not (p.role == "engineer" or p.valveman_id == valveman_id):
        await ws.close(code=4401)
        return
    await _pump(ws, f"valveman:{valveman_id}")
