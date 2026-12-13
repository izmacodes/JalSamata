"""Authentication (JWT), authorization (roles), identity hashing, rate limiting, audit."""
from __future__ import annotations

import hashlib
import hmac
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

import bcrypt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from sqlmodel import Session

from .config import settings
from .models import AuditLog

ALGO = "HS256"
bearer = HTTPBearer(auto_error=False)


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode()


def verify_password(pw: str, h: str) -> bool:
    try:
        return bcrypt.checkpw(pw.encode(), h.encode())
    except ValueError:
        return False


def hash_identity(kind: str, raw: str) -> str:
    """Keyed hash of a device token or phone number. The raw value is never stored."""
    norm = raw.strip()
    if kind == "phone":
        norm = "".join(ch for ch in norm if ch.isdigit())[-10:]
    return hmac.new(settings.identity_salt.encode(), f"{kind}:{norm}".encode(), hashlib.sha256).hexdigest()


def create_token(sub: str, role: str, valveman_id: int | None = None) -> str:
    exp = datetime.now(timezone.utc) + timedelta(minutes=settings.jwt_ttl_minutes)
    return jwt.encode({"sub": sub, "role": role, "vm": valveman_id, "exp": exp}, settings.jwt_secret, ALGO)


class Principal:
    def __init__(self, sub: str, role: str, valveman_id: int | None):
        self.sub, self.role, self.valveman_id = sub, role, valveman_id


def current_principal(cred: HTTPAuthorizationCredentials | None = Depends(bearer)) -> Principal:
    if cred is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "authentication required",
                            headers={"WWW-Authenticate": "Bearer"})
    try:
        data = jwt.decode(cred.credentials, settings.jwt_secret, algorithms=[ALGO])
    except JWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid or expired token",
                            headers={"WWW-Authenticate": "Bearer"})
    return Principal(data["sub"], data["role"], data.get("vm"))


def require_engineer(p: Principal = Depends(current_principal)) -> Principal:
    if p.role != "engineer":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "engineer role required")
    return p


def decode_ws_token(token: str | None) -> Principal | None:
    if not token:
        return None
    try:
        d = jwt.decode(token, settings.jwt_secret, algorithms=[ALGO])
        return Principal(d["sub"], d["role"], d.get("vm"))
    except JWTError:
        return None


class RateLimiter:
    """In-memory sliding-window limiter (per process). Production: use Redis."""

    def __init__(self):
        self._hits: dict[str, deque] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, key: str, limit: int, per_s: float = 60.0) -> None:
        now = time.monotonic()
        with self._lock:
            q = self._hits[key]
            while q and now - q[0] > per_s:
                q.popleft()
            if len(q) >= limit:
                raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too many requests, slow down",
                                    headers={"Retry-After": str(int(per_s - (now - q[0])) + 1)})
            q.append(now)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


limiter = RateLimiter()


def client_ip(req: Request) -> str:
    return req.client.host if req.client else "unknown"


def audit(session: Session, actor: str, action: str, **detail) -> None:
    session.add(AuditLog(actor=actor, action=action, detail=detail))


def require_demo_mode() -> None:
    if not settings.demo_mode:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "demo endpoints are disabled")

