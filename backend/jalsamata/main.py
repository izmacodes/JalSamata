"""FastAPI application entrypoint.  Run: uvicorn jalsamata.main:app"""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlmodel import Session, select

from . import services as sv
from .api import engineer, field
from .config import settings
from .db import engine, get_session, init_db
from .hub import hub
from .models import Network
from .security import Principal, require_demo_mode, require_engineer


@asynccontextmanager
async def lifespan(app: FastAPI):
    hub.bind(asyncio.get_running_loop())
    init_db()
    with Session(engine) as s:
        if s.exec(select(Network)).first() is None:
            from .seed import reset_demo
            reset_demo()
    yield


app = FastAPI(title="JalSamata API", version="0.1.0", lifespan=lifespan,
              description="Equity-aware valve scheduling decision support. Decision support only: "
                          "JalSamata never operates physical valves or dispatches tankers by itself.")
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_credentials=False,
                   allow_methods=["*"], allow_headers=["*"])
app.include_router(engineer.router, prefix="/api")
app.include_router(field.router, prefix="/api")
app.include_router(field.demo, prefix="/api")


@app.get("/api/health", tags=["meta"])
def health(s: Session = Depends(get_session)):
    st = sv.get_app_state(s)
    return {"status": "ok", "demo_mode": settings.demo_mode, "network_id": st.get("network_id"),
            "service_date": sv.service_date(s)}


@app.get("/api/demo/state", tags=["demo"], dependencies=[Depends(require_demo_mode)])
def demo_state(s: Session = Depends(get_session)):
    return sv.get_app_state(s)


@app.post("/api/demo/cached-optimized", tags=["demo"], dependencies=[Depends(require_demo_mode)])
def cached_optimized(network_id: int, s: Session = Depends(get_session), p: Principal = Depends(require_engineer)):
    from .seed import load_cached_optimized
    sched = load_cached_optimized(s, network_id, p.sub)
    if sched is None:
        raise HTTPException(404, "no cached optimization available; run scripts/build_demo_cache.py")
    return {"schedule_id": sched.id, "metrics": sched.metrics, "cached": True}


# Serve the built frontend (production). In development Vite serves it and proxies /api.
DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        f = DIST / path
        if path and f.is_file() and DIST in f.resolve().parents:
            return FileResponse(f)
        return FileResponse(DIST / "index.html")
