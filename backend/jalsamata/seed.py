"""Demo environment: (re)build the synthetic ward, users, valvemen and the manual baseline."""
from __future__ import annotations

import json
import os
from pathlib import Path
from datetime import datetime

from sqlmodel import Session, SQLModel

from . import services as sv
from .config import DATA_DIR, settings
from .db import engine
from .hydraulics.demo_ward import build
from .realdata.build import build as build_real
from .models import Network, Schedule, User, Valveman
from .optimizer.heuristic import manual_baseline
from .equity import result_metrics
from .security import audit, hash_password

CACHE = DATA_DIR / "demo_cache.json"  # synthetic ward (kept for backward compatibility)
ENGINEER_USER = os.getenv("JALSAMATA_ENGINEER_USER", "engineer")
ENGINEER_PASSWORD = os.getenv("JALSAMATA_ENGINEER_PASSWORD", "jalsamata-demo")
VALVEMEN = [("Ramesh K.", "bicycle", "vm1", os.getenv("JALSAMATA_VM1_PIN", "1111")),
            ("Lakshmi S.", "bicycle", "vm2", os.getenv("JALSAMATA_VM2_PIN", "2222"))]
# demo operators for the real-geometry Dharwad network (names are placeholders, not real staff)
REAL_VALVEMEN = [("Valveman 1 (demo)", "bicycle", "vm3", os.getenv("JALSAMATA_VM3_PIN", "3333")),
                 ("Valveman 2 (demo)", "bicycle", "vm4", os.getenv("JALSAMATA_VM4_PIN", "4444"))]
REAL_AREAS = ["dharwad_saptapur"]


def cache_path(net) -> "Path":
    stem = Path(net.inp_path).stem
    return CACHE if stem == "demo_ward" else DATA_DIR / f"{stem}_cache.json"


def _seed_network(s2: Session, net, valvemen) -> Schedule:
    for name, mode, user, pin in valvemen:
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
    return sched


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
        sched = _seed_network(s2, net, VALVEMEN)
        real_ids = []
        for key in REAL_AREAS:
            rinp, rzones = build_real(key)  # offline, from cached OSM / SRTM / WorldPop sources
            rnet = sv.register_network(s2, json.loads(rzones.read_text())["name"], rinp, rzones, synthetic=False)
            _seed_network(s2, rnet, REAL_VALVEMEN)
            real_ids.append(rnet.id)
        audit(s2, "system", "demo.reset", network_id=net.id)
        s2.commit()
        return {"network_id": net.id, "manual_schedule_id": sched.id, "synthetic": True,
                "real_network_ids": real_ids}


def load_cached_optimized(s: Session, network_id: int, actor: str) -> Schedule | None:
    """Fallback for live demos: a previously computed optimized schedule (default multipliers)."""
    net = s.get(Network, network_id)
    path = cache_path(net) if net else None
    if path is None or not path.exists():
        return None
    data = json.loads(path.read_text())
    base = sv.manual_schedule(s, network_id)
    return sv.create_schedule(s, network_id, data["schedule"], "optimized", data["method"] + " (cached)",
                              data["metrics"], actor, parent_id=base.id if base else None,
                              detail={"cached": True, "computed_at": data.get("computed_at"),
                                      "elapsed_s": data.get("elapsed_s"), "n_simulations": data.get("n_simulations"),
                                      "baseline_metrics": data.get("baseline_metrics")})
