"""Central configuration. Every engineering assumption lives here and is overridable
through environment variables prefixed ``JALSAMATA_``. None of these values are
field-measured; they are documented planning assumptions."""
from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.getenv("JALSAMATA_DATA_DIR", BACKEND_DIR / "data"))


def _f(name: str, default: float) -> float:
    return float(os.getenv(f"JALSAMATA_{name}", default))


def _i(name: str, default: int) -> int:
    return int(os.getenv(f"JALSAMATA_{name}", default))


def _b(name: str, default: bool) -> bool:
    return os.getenv(f"JALSAMATA_{name}", str(default)).lower() in {"1", "true", "yes", "on"}


def _jwt_secret() -> str:
    """Use JALSAMATA_JWT_SECRET when set. Otherwise keep one random secret in a local,
    git-ignored file so sign-ins survive a server restart (a fresh random secret on every
    start would invalidate every token a browser still holds)."""
    env = os.getenv("JALSAMATA_JWT_SECRET", "")
    if env:
        return env
    path = DATA_DIR / ".jwt_secret"
    try:
        if path.exists():
            s = path.read_text().strip()
            if len(s) >= 32:
                return s
        path.parent.mkdir(parents=True, exist_ok=True)
        s = secrets.token_urlsafe(48)
        path.write_text(s)
        path.chmod(0o600)
        return s
    except OSError:
        return secrets.token_urlsafe(48)


@dataclass
class Settings:
    # --- runtime -----------------------------------------------------------
    database_url: str = os.getenv("JALSAMATA_DATABASE_URL", f"sqlite:///{DATA_DIR / 'jalsamata.db'}")
    demo_mode: bool = _b("DEMO_MODE", True)
    jwt_secret: str = field(default_factory=_jwt_secret)
    jwt_ttl_minutes: int = _i("JWT_TTL_MINUTES", 12 * 60)
    identity_salt: str = os.getenv("JALSAMATA_IDENTITY_SALT", "jalsamata-demo-salt-change-me")
    webhook_secret: str = os.getenv("JALSAMATA_WEBHOOK_SECRET", "demo-webhook-secret")
    cors_origins: list[str] = field(default_factory=lambda: os.getenv(
        "JALSAMATA_CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(","))

    # --- hydraulics (assumptions) -----------------------------------------
    lpcd: float = _f("LPCD", 135.0)                 # litres/capita/day requirement (CPHEEO norm)
    pdd_required_pressure_m: float = _f("PDD_REQ_P", 10.0)
    pdd_minimum_pressure_m: float = _f("PDD_MIN_P", 0.5)
    hydraulic_step_s: int = _i("HYD_STEP_S", 300)
    sim_duration_h: int = _i("SIM_DURATION_H", 24)

    # --- equity objective -------------------------------------------------
    tau: float = _f("TAU", 0.5)
    mu: float = _f("MU", 2.0)

    # --- optimizer --------------------------------------------------------
    optimizer_sim_budget: int = _i("OPT_BUDGET", 160)
    optimizer_time_limit_s: float = _f("OPT_TIME_LIMIT_S", 50.0)
    move_minutes: int = _i("MOVE_MIN", 5)
    move_turns: float = _f("MOVE_TURNS", 0.25)

    # --- routing (assumptions) --------------------------------------------
    walk_kmh: float = _f("WALK_KMH", 4.5)
    bicycle_kmh: float = _f("BICYCLE_KMH", 12.0)
    tw_tolerance_min: float = _f("TW_TOL_MIN", 10.0)
    service_base_s: float = _f("SERVICE_BASE_S", 30.0)
    service_per_turn_s: float = _f("SERVICE_PER_TURN_S", 15.0)
    detour_factor: float = _f("DETOUR_FACTOR", 1.3)   # street distance / straight line

    # --- calibration ------------------------------------------------------
    enkf_members: int = _i("ENKF_MEMBERS", 40)
    enkf_inflation: float = _f("ENKF_INFLATION", 1.05)
    enkf_clip: float = _f("ENKF_CLIP", 1.5)
    enkf_prior_sd: float = _f("ENKF_PRIOR_SD", 0.25)
    multiplier_min: float = _f("MULT_MIN", 0.5)
    multiplier_max: float = _f("MULT_MAX", 2.0)
    report_obs_sd: float = _f("REPORT_OBS_SD", 0.3)   # sd of a single resident report
    quorum_n_eff: float = _f("QUORUM_NEFF", 3.0)
    max_reporter_weight: float = _f("MAX_REPORTER_WEIGHT", 3.0)
    beta_prior_a: float = _f("BETA_A", 2.0)
    beta_prior_b: float = _f("BETA_B", 2.0)

    # --- tanker -----------------------------------------------------------
    lifeline_s: float = _f("LIFELINE_S", 0.6)
    tanker_capacity_l: float = _f("TANKER_L", 10000.0)

    # --- rate limiting ----------------------------------------------------
    report_rate_per_min: int = _i("REPORT_RATE_PER_MIN", 6)


settings = Settings()
DATA_DIR.mkdir(parents=True, exist_ok=True)
