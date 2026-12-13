"""In-process event hub (WebSocket fan-out) and background job runner.

Worker threads publish through ``loop.call_soon_threadsafe`` so the asyncio
event loop owns all WebSocket queues. Single-process by design for the demo;
a multi-worker deployment would swap this for Redis pub/sub + a task queue.
"""
from __future__ import annotations

import asyncio
import threading
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Callable

from sqlmodel import Session

from .db import engine
from .models import Job, utcnow


class Hub:
    def __init__(self):
        self.loop: asyncio.AbstractEventLoop | None = None
        self._subs: dict[str, set[asyncio.Queue]] = {}
        self._lock = threading.Lock()

    def bind(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop

    def subscribe(self, channel: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=500)
        with self._lock:
            self._subs.setdefault(channel, set()).add(q)
        return q

    def unsubscribe(self, channel: str, q: asyncio.Queue) -> None:
        with self._lock:
            self._subs.get(channel, set()).discard(q)

    def publish(self, channel: str, message: dict) -> None:
        if self.loop is None:
            return
        with self._lock:
            queues = list(self._subs.get(channel, ()))

        def _put():
            for q in queues:
                if q.full():
                    try:
                        q.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                q.put_nowait(message)
        try:
            self.loop.call_soon_threadsafe(_put)
        except RuntimeError:
            pass  # loop closed (shutdown/tests)


hub = Hub()
_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="jalsamata-job")


def submit_job(kind: str, actor: str, fn: Callable[[Callable[[dict], None]], dict]) -> str:
    """fn(progress) -> result dict. Progress and completion are persisted and broadcast."""
    jid = uuid.uuid4().hex[:12]
    with Session(engine) as s:
        s.add(Job(id=jid, kind=kind, created_by=actor))
        s.commit()

    progress_buf: list[dict] = []

    def progress(entry: dict) -> None:
        progress_buf.append(entry)
        hub.publish(f"job:{jid}", {"type": "progress", "job": jid, "entry": entry})
        hub.publish("console", {"type": "job_progress", "job": jid, "kind": kind, "entry": entry})

    def run():
        _set(jid, status="running")
        hub.publish(f"job:{jid}", {"type": "status", "job": jid, "status": "running"})
        try:
            result = fn(progress)
            _set(jid, status="done", result=result, progress=progress_buf[-200:], finished_at=utcnow())
            hub.publish(f"job:{jid}", {"type": "status", "job": jid, "status": "done", "result": result})
            hub.publish("console", {"type": "job_done", "job": jid, "kind": kind})
        except Exception as exc:  # report, never swallow
            traceback.print_exc()
            _set(jid, status="failed", error=f"{type(exc).__name__}: {exc}", progress=progress_buf[-200:],
                 finished_at=utcnow())
            hub.publish(f"job:{jid}", {"type": "status", "job": jid, "status": "failed", "error": str(exc)})
            hub.publish("console", {"type": "job_failed", "job": jid, "kind": kind, "error": str(exc)})

    _pool.submit(run)
    return jid


def _set(jid: str, **fields) -> None:
    with Session(engine) as s:
        job = s.get(Job, jid)
        for k, v in fields.items():
            setattr(job, k, v)
        s.add(job)
        s.commit()
