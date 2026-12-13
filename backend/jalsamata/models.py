"""Persistence model (SQLModel / SQLite for the demo; schema is PostgreSQL-compatible)."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import JSON, Column, UniqueConstraint
from sqlmodel import Field, SQLModel


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    username: str = Field(index=True, unique=True)
    password_hash: str
    role: str = Field(index=True)  # engineer | valveman
    valveman_id: Optional[int] = Field(default=None, foreign_key="valveman.id")
    created_at: datetime = Field(default_factory=utcnow)


class Network(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    inp_path: str
    zones_path: str
    synthetic: bool = True
    created_at: datetime = Field(default_factory=utcnow)


class Zone(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("network_id", "code"),)
    id: Optional[int] = Field(default=None, primary_key=True)
    network_id: int = Field(foreign_key="network.id", index=True)
    code: str
    name: str
    valve_code: str
    demand_multiplier: float = 1.0
    multiplier_sd: float = 0.25


class Node(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("network_id", "code"),)
    id: Optional[int] = Field(default=None, primary_key=True)
    network_id: int = Field(foreign_key="network.id", index=True)
    code: str
    zone_code: str = Field(index=True)
    street_code: str = Field(index=True, unique=True)
    street_name: str
    population: int
    required_l: float
    elevation: float
    lon: float
    lat: float


class Valve(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("network_id", "code"),)
    id: Optional[int] = Field(default=None, primary_key=True)
    network_id: int = Field(foreign_key="network.id", index=True)
    code: str
    zone_code: str
    full_turns: int
    landmark: str
    lon: float
    lat: float


class Valveman(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    network_id: int = Field(foreign_key="network.id", index=True)
    name: str
    mode: str = "bicycle"  # walk | bicycle
    shift_start_min: int = 270
    shift_end_min: int = 720


class Schedule(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    network_id: int = Field(foreign_key="network.id", index=True)
    service_date: str = Field(index=True)
    kind: str  # manual | optimized | replanned
    status: str = Field(default="draft", index=True)  # draft | active | superseded
    parent_id: Optional[int] = Field(default=None, foreign_key="schedule.id")
    method: str = "manual"
    windows: list = Field(default_factory=list, sa_column=Column(JSON))
    metrics: dict = Field(default_factory=dict, sa_column=Column(JSON))
    detail: dict = Field(default_factory=dict, sa_column=Column(JSON))
    created_by: str = "system"
    created_at: datetime = Field(default_factory=utcnow)


class ScheduleEvent(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("schedule_id", "event_key"),)
    id: Optional[int] = Field(default=None, primary_key=True)
    schedule_id: int = Field(foreign_key="schedule.id", index=True)
    event_key: str  # e.g. V_A:open
    valve_code: str
    action: str     # OPEN | CLOSE | SET
    turns: float
    target_min: float
    status: str = "pending"  # pending | done | cant_do
    reason: Optional[str] = None
    completed_at: Optional[datetime] = None
    completed_min: Optional[float] = None  # time of day (service clock) when executed


class Route(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    schedule_id: int = Field(foreign_key="schedule.id", index=True)
    valveman_id: int = Field(foreign_key="valveman.id", index=True)
    version: int = 1
    distance_m: float = 0
    changes: list = Field(default_factory=list, sa_column=Column(JSON))
    created_at: datetime = Field(default_factory=utcnow)


class RouteStep(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    route_id: int = Field(foreign_key="route.id", index=True)
    event_id: int = Field(foreign_key="scheduleevent.id")
    seq: int
    planned_min: float
    travel_m: float
    travel_min: float
    status: str = "pending"  # pending | done | cant_do
    reason: Optional[str] = None
    client_op_id: Optional[str] = Field(default=None, index=True)
    completed_at: Optional[datetime] = None


class Reporter(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    device_hash: Optional[str] = Field(default=None, index=True, unique=True)
    phone_hash: Optional[str] = Field(default=None, index=True, unique=True)
    alpha: float = 2.0
    beta: float = 2.0
    synthetic: bool = False
    created_at: datetime = Field(default_factory=utcnow)


class Report(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("reporter_id", "street_code", "service_date"),)
    id: Optional[int] = Field(default=None, primary_key=True)
    reporter_id: int = Field(foreign_key="reporter.id", index=True)
    network_id: int = Field(foreign_key="network.id", index=True)
    street_code: str = Field(index=True)
    node_code: str
    zone_code: str = Field(index=True)
    service_date: str = Field(index=True)
    category: str
    tap_time_min: Optional[int] = None
    submitted_min: Optional[int] = None
    channel: str = "web"  # web | ivr | whatsapp | synthetic
    status: str = "pending"  # pending | accepted | discounted | rejected
    weight: float = 0.0
    reasons: list = Field(default_factory=list, sa_column=Column(JSON))
    synthetic: bool = False
    created_at: datetime = Field(default_factory=utcnow)


class CalibrationRun(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    network_id: int = Field(foreign_key="network.id", index=True)
    service_date: str
    schedule_id: Optional[int] = Field(default=None, foreign_key="schedule.id")
    status: str = "ok"
    n_reports: int = 0
    prior: dict = Field(default_factory=dict, sa_column=Column(JSON))
    posterior: dict = Field(default_factory=dict, sa_column=Column(JSON))
    result: dict = Field(default_factory=dict, sa_column=Column(JSON))
    applied: bool = False
    created_by: str = "system"
    created_at: datetime = Field(default_factory=utcnow)


class Disruption(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    network_id: int = Field(foreign_key="network.id", index=True)
    service_date: str = Field(index=True)
    kind: str
    start_min: int
    end_min: Optional[int] = None
    pipe: Optional[str] = None
    factor: float = 1.0
    status: str = "active"
    schedule_id: Optional[int] = Field(default=None, foreign_key="schedule.id")
    result: dict = Field(default_factory=dict, sa_column=Column(JSON))
    created_by: str = "system"
    created_at: datetime = Field(default_factory=utcnow)


class TankerTask(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    network_id: int = Field(foreign_key="network.id", index=True)
    service_date: str
    disruption_id: Optional[int] = Field(default=None, foreign_key="disruption.id")
    zone_code: str
    deficit_l: float
    loads: int
    drop_node: str
    drop_street: str
    lon: float
    lat: float
    affected_population: int = 0
    status: str = "recommended"  # recommended | approved | rejected
    decided_by: Optional[str] = None
    decided_at: Optional[datetime] = None
    created_at: datetime = Field(default_factory=utcnow)


class Job(SQLModel, table=True):
    id: str = Field(primary_key=True)
    kind: str
    status: str = "queued"  # queued | running | done | failed
    progress: list = Field(default_factory=list, sa_column=Column(JSON))
    result: dict = Field(default_factory=dict, sa_column=Column(JSON))
    error: Optional[str] = None
    created_by: str = "system"
    created_at: datetime = Field(default_factory=utcnow)
    finished_at: Optional[datetime] = None


class AuditLog(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    ts: datetime = Field(default_factory=utcnow, index=True)
    actor: str
    action: str = Field(index=True)
    detail: dict = Field(default_factory=dict, sa_column=Column(JSON))


class AppState(SQLModel, table=True):
    key: str = Field(primary_key=True)
    value: dict = Field(default_factory=dict, sa_column=Column(JSON))
