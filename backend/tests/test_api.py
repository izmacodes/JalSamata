"""API / workflow tests against a fresh SQLite database (acceptance criteria)."""
import os
import tempfile
import time

import pytest

os.environ.setdefault("JALSAMATA_DATABASE_URL", "sqlite:///" + tempfile.mktemp(suffix=".db"))

from fastapi.testclient import TestClient  # noqa: E402

from jalsamata.main import app  # noqa: E402


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        c.post("/api/demo/reset", headers=_login(c))
        yield c


def _login(c, u="engineer", p="jalsamata-demo"):
    r = c.post("/api/auth/login", json={"username": u, "password": p})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _wait(c, H, jid, timeout=120):
    t = time.time()
    while time.time() - t < timeout:
        j = c.get(f"/api/jobs/{jid}", headers=H).json()
        if j["status"] in ("done", "failed"):
            return j
        time.sleep(0.3)
    raise TimeoutError(jid)


def test_auth_required_and_roles(client):
    assert client.get("/api/networks").status_code == 401
    assert client.get("/api/networks", headers={"Authorization": "Bearer nonsense"}).status_code == 401
    assert client.post("/api/auth/login", json={"username": "engineer", "password": "wrong"}).status_code == 401
    vm = _login(client, "vm1", "1111")
    assert client.get("/api/networks", headers=vm).status_code == 403
    assert client.post("/api/demo/inject-reports", json={"network_id": 1}, headers=vm).status_code == 403
    assert client.get("/api/valveman/2/route", headers=vm).status_code == 403
    assert client.get("/api/valveman/1/route", headers=vm).status_code == 200


def test_resident_duplicate_counted_once_and_validation(client):
    tok = "device-token-abcdef-123456"
    r1 = client.post("/api/reports", json={"street_code": "b3", "category": "low_pressure", "device_token": tok})
    r2 = client.post("/api/reports", json={"street_code": "b3", "category": "no_water", "device_token": tok})
    assert r1.json()["duplicate"] is False and r2.json()["duplicate"] is True
    assert r2.json()["counts"]["total"] == 1
    assert client.post("/api/reports", json={"street_code": "b3", "category": "flood", "device_token": tok}
                       ).status_code == 422
    assert client.post("/api/reports", json={"street_code": "zz9", "category": "no_water",
                                             "device_token": tok}).status_code == 404
    today = client.get("/api/r/b3/today").json()
    assert today["window"] is not None and today["counts"]["total"] == 1


def test_report_rate_limit(client):
    tok = "rate-limit-device-0000001"
    codes = [client.post("/api/reports", json={"street_code": f"c{i % 8 + 1}", "category": "no_water",
                                               "device_token": tok}).status_code for i in range(10)]
    assert 429 in codes


def test_report_visible_on_console_within_2s(client):
    H = _login(client)
    with client.websocket_connect(f"/api/ws/console?token={H['Authorization'][7:]}") as ws:
        t0 = time.time()
        client.post("/api/reports", json={"street_code": "d2", "category": "no_water",
                                          "device_token": "ws-latency-device-000001"})
        while True:
            msg = ws.receive_json()
            if msg["type"] == "report":
                break
        assert msg["street_code"] == "d2"
        assert time.time() - t0 < 2.0


def test_ws_rejects_without_token(client):
    from starlette.websockets import WebSocketDisconnect
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/ws/console") as ws:
            ws.receive_json()


def test_full_workflow(client):
    H = _login(client)
    st = client.get("/api/networks/1/state", headers=H).json()
    assert st["network"]["synthetic"] is True and len(st["nodes"]) == 64
    base_j = st["active"]["metrics"]["jain_w"]

    t0 = time.time()
    job = _wait(client, H, client.post("/api/schedules/optimize", json={"network_id": 1}, headers=H).json()["job_id"])
    assert job["status"] == "done", job["error"]
    assert time.time() - t0 < 60  # acceptance: optimization under 60 s on the demo ward
    assert job["result"]["metrics"]["jain_w"] > base_j

    act = client.post(f"/api/schedules/{job['result']['schedule_id']}/activate", headers=H).json()
    assert act["status"] == "ok" and not act["unassigned"]

    vm = _login(client, "vm1", "1111")
    route = client.get("/api/valveman/1/route", headers=vm).json()
    step = route["steps"][0]
    body = {"status": "done", "client_op_id": "offline-op-xyz"}
    a = client.post(f"/api/route-steps/{step['id']}/complete", json=body, headers=vm).json()
    b = client.post(f"/api/route-steps/{step['id']}/complete", json=body, headers=vm).json()
    assert a["duplicate"] is False and b["duplicate"] is True
    assert client.post(f"/api/route-steps/{route['steps'][1]['id']}/complete", json={"status": "cant_do"},
                       headers=vm).status_code == 422  # reason required

    client.post("/api/demo/clock", json={"now_min": 720}, headers=H)
    inj = client.post("/api/demo/inject-reports", json={"network_id": 1, "noise": 0.0}, headers=H).json()
    assert inj["added"] == 192 and inj["synthetic"] is True
    cal = _wait(client, H, client.post("/api/calibration/run", json={"network_id": 1}, headers=H).json()["job_id"])
    assert cal["status"] == "done", cal["error"]
    assert cal["result"]["status"] == "ok"
    zones = {z["code"]: z["multiplier"] for z in client.get("/api/networks/1/state", headers=H).json()["zones"]}
    assert zones == pytest.approx(cal["result"]["posterior"], abs=1e-3)  # calibration updated the model

    client.post("/api/demo/clock", json={"now_min": 420}, headers=H)
    t0 = time.time()
    d = client.post("/api/disruptions", json={"network_id": 1, "kind": "power_cut", "end_min": 480}, headers=H).json()
    dj = _wait(client, H, d["job_id"])
    assert dj["status"] == "done", dj["error"]
    assert time.time() - t0 < 30  # acceptance: re-planning under 30 s
    assert any(r["version"] >= 3 for r in dj["result"]["routes"])
    # the completed step is preserved in the new plan
    st = client.get("/api/networks/1/state", headers=H).json()
    done = [e for e in st["events"] if e["status"] == "done"]
    assert any(e["key"] == step["event_key"] for e in done)

    tk = client.get("/api/tanker-tasks?network_id=1", headers=H).json()
    if tk["tasks"]:
        t = tk["tasks"][0]
        assert t["status"] == "recommended"  # never auto-dispatched
        assert client.post(f"/api/tanker-tasks/{t['id']}/decision", json={"decision": "approve"},
                           headers=vm).status_code == 403
        assert client.post(f"/api/tanker-tasks/{t['id']}/decision", json={"decision": "approve"},
                           headers=H).json()["status"] == "approved"


def test_webhooks_need_secret(client):
    data = {"caller": "+91 98765 43210", "street_code": "e1", "digits": "2"}
    assert client.post("/api/webhooks/ivr", data=data).status_code == 401
    r = client.post("/api/webhooks/ivr", data=data, headers={"x-webhook-secret": "demo-webhook-secret"})
    assert r.status_code == 200
    r2 = client.post("/api/webhooks/whatsapp", data={"sender": "9876543210", "body": "e1 3"},
                     headers={"x-webhook-secret": "demo-webhook-secret"})
    assert r2.json()["duplicate"] is True  # same phone (normalised) + street + day


def test_demo_endpoints_disabled_outside_demo_mode(client):
    from jalsamata.config import settings
    H = _login(client)
    settings.demo_mode = False
    try:
        assert client.post("/api/demo/inject-reports", json={"network_id": 1}, headers=H).status_code == 404
        assert client.post("/api/demo/reset", headers=H).status_code == 404
    finally:
        settings.demo_mode = True


def test_offline_op_after_replan_is_remapped(client):
    H = _login(client)
    client.post("/api/demo/reset", headers=H)
    vm = _login(client, "vm1", "1111")
    H = _login(client)
    old = client.get("/api/valveman/1/route", headers=vm).json()
    step = old["steps"][-1]  # a late step, still pending after the re-plan
    client.post("/api/demo/clock", json={"now_min": 300}, headers=H)
    d = client.post("/api/disruptions", json={"network_id": 1, "kind": "source_shortfall", "factor": 0.7},
                    headers=H).json()
    assert _wait(client, H, d["job_id"])["status"] == "done"
    r = client.post(f"/api/route-steps/{step['id']}/complete",
                    json={"status": "done", "client_op_id": "queued-before-replan"}, headers=vm).json()
    st = client.get("/api/networks/1/state", headers=H).json()
    ev = [e for e in st["events"] if e["key"] == step["event_key"]]
    assert ev, "late event should survive a source-shortfall re-plan"
    assert r.get("remapped_from_step") == step["id"]
    assert ev[0]["status"] == "done"


def test_bayesian_option_beats_baseline(client):
    H = _login(client)
    client.post("/api/demo/reset", headers=H)
    j = _wait(client, H, client.post("/api/schedules/optimize", json={"network_id": 1, "method": "bayesian"},
                                     headers=H).json()["job_id"])
    assert j["status"] == "done", j["error"]
    assert j["result"]["metrics"]["jain_w"] > j["result"]["baseline_metrics"]["jain_w"]
    assert j["result"]["elapsed_s"] < 60


def test_real_network_registered_with_provenance_and_profile(client):
    H = _login(client)
    nets = client.get("/api/networks", headers=H).json()
    real = [n for n in nets if n["data_class"] == "real-geometry-inferred-network"]
    assert len(real) == 1 and real[0]["synthetic"] is False
    assert any(n["data_class"] == "synthetic" for n in nets)
    rid = real[0]["id"]
    st = client.get(f"/api/networks/{rid}/state", headers=H).json()
    assert st["network"]["provenance"]["osm"]["license"].startswith("ODbL")
    assert st["network"]["summary"]["junctions"] == len(st["nodes"])
    assert any(len(p["coords"]) > 2 for p in st["pipes"])  # street-following geometry
    assert any(p["trunk"] for p in st["pipes"])
    # manual baselines of the two networks use the same valve ids/windows: results must differ
    assert st["manual"]["metrics"] != client.get("/api/networks/1/state", headers=H).json()["manual"]["metrics"]
    node = st["nodes"][0]["code"]
    pr = client.get(f"/api/networks/{rid}/profile?node={node}&plan=manual", headers=H).json()
    assert pr["path"][0]["id"] == st["depot"]["node"] and pr["path"][-1]["id"] == node
    assert all(len(p["pressure_m"]) == len(pr["times_min"]) for p in pr["path"])
    assert [p["dist_m"] for p in pr["path"]] == sorted(p["dist_m"] for p in pr["path"])
    assert client.get(f"/api/networks/{rid}/profile?node=NOPE", headers=H).status_code == 404
    assert client.get(f"/api/networks/{rid}/profile?node={node}").status_code == 401
    # resident page of a real street is labelled
    code = st["nodes"][0]["street_code"]
    r = client.get(f"/api/r/{code}/today").json()
    assert r["data_class"] == "real-geometry-inferred-network" and r["synthetic_network"] is False
    # the real network has its own valvemen
    vm = _login(client, "vm3", "3333")
    me = client.post("/api/auth/login", json={"username": "vm3", "password": "3333"}).json()["valveman_id"]
    route = client.get(f"/api/valveman/{me}/route", headers=vm).json()
    assert route["steps"] and all(s["zone"] in "ABCDEFGH" for s in route["steps"])
