"""Demo environment: (re)build the synthetic ward, users, valvemen and the manual baseline."""
from __future__ import annotations

import json
import os
from datetime import datetime

from sqlmodel import Session, SQLModel

from . import services as sv
from .config import DATA_DIR, settings
from .db import engine
from .hydraulics.demo_ward import build
from .models import Schedule, User, Valveman
from .optimizer.heuristic import manual_baseline
from .equity import result_metrics
from .security import audit, hash_password

CACHE = DATA_DIR / "demo_cache.json"
ENGINEER_USER = os.getenv("JALSAMATA_ENGINEER_USER", "engineer")
ENGINEER_PASSWORD = os.getenv("JALSAMATA_ENGINEER_PASSWORD", "jalsamata-demo")
VALVEMEN = [("Ramesh K.", "bicycle", "vm1", os.getenv("JALSAMATA_VM1_PIN", "1111")),
            ("Lakshmi S.", "bicycle", "vm2", os.getenv("JALSAMATA_VM2_PIN", "2222"))]


def reset_demo(s: Session | None = None) -> dict:
    if s is not None:
        s.close()
    SQLModel.metadata.drop_all(engine)
    SQLModel.metadata.create_all(engine)
    sv._models.clear()
    sv._sim_cache.clear()
    inp, zones = build()
    with Session(engine) as s2:
        sv.set_app_state(s2, service_date=datetime.now(sv.IST).date().isoformat(), now_min=270,
                         network_id=None, inject_seq=0)
        net = sv.register_network(s2, json.loads(zones.read_text())["name"], inp, zones, synthetic=True)
        sv.set_app_state(s2, network_id=net.id)
        s2.add(User(username=ENGINEER_USER, password_hash=hash_password(ENGINEER_PASSWORD), role="engineer"))
        for name, mode, user, pin in VALVEMEN:
            vm = Valveman(network_id=net.id, name=name, mode=mode)
            s2.add(vm)
            s2.flush()
            s2.add(User(username=user, password_hash=hash_password(pin), role="valveman", valveman_id=vm.id))
        model = sv.model_for(s2, net.id)
        base = manual_baseline(model)
        res = model.simulate(base)
        sched = sv.create_schedule(s2, net.id, [w.as_dict() for w in base], "manual", "manual-route-order",
                                   result_metrics(res), "system")
        sv.activate_schedule(s2, sched, "system", reason="manual baseline")
        audit(s2, "system", "demo.reset", network_id=net.id)
        s2.commit()
        return {"network_id": net.id, "manual_schedule_id": sched.id, "synthetic": True}


def load_cached_optimized(s: Session, network_id: int, actor: str) -> Schedule | None:
    """Fallback for live demos: a previously computed optimized schedule (default multipliers)."""
    if not CACHE.exists():
        return None
    data = json.loads(CACHE.read_text())
    base = sv.manual_schedule(s, network_id)
    return sv.create_schedule(s, network_id, data["schedule"], "optimized", data["method"] + " (cached)",
                              data["metrics"], actor, parent_id=base.id if base else None,
                              detail={"cached": True, "computed_at": data.get("computed_at"),
                                      "elapsed_s": data.get("elapsed_s"), "n_simulations": data.get("n_simulations"),
                                      "baseline_metrics": data.get("baseline_metrics")})
