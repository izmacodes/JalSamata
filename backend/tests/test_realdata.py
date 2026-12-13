"""Real-geometry network (Saptapur, Dharwad): built offline from cached OSM / SRTM / WorldPop."""
import json
import socket

import pytest

from jalsamata.hydraulics.simulator import HydraulicModel
from jalsamata.optimizer.heuristic import OptimizeConfig, Optimizer, manual_baseline
from jalsamata.realdata.build import AREAS, SOURCES, bbox_population, build, geometry, key_of
from jalsamata.equity import result_metrics


@pytest.fixture(scope="module")
def built(tmp_path_factory, monkeypatch_module):
    # the build must not touch the network: everything comes from the committed source cache
    def no_net(*a, **k):
        raise AssertionError("realdata.build attempted a network connection")
    monkeypatch_module.setattr(socket.socket, "connect", no_net)
    out = tmp_path_factory.mktemp("real")
    inp, zones = build("dharwad_saptapur", out_dir=out)
    monkeypatch_module.undo()
    return inp, zones, json.loads(zones.read_text())


@pytest.fixture(scope="module")
def monkeypatch_module():
    mp = pytest.MonkeyPatch()
    yield mp
    mp.undo()


def test_build_is_offline_and_deterministic(built, tmp_path):
    inp, zones, meta = built
    inp2, zones2 = build("dharwad_saptapur", out_dir=tmp_path)
    assert inp.read_text() == inp2.read_text()
    assert zones.read_text() == zones2.read_text()


def test_labelled_as_real_geometry_with_provenance(built):
    _, _, meta = built
    assert meta["synthetic"] is False
    assert meta["data_class"] == "real-geometry-inferred-network"
    assert meta["source"]["assumed"] is True
    prov = meta["provenance"]
    assert prov["osm"]["license"].startswith("ODbL") and "OpenStreetMap" in prov["osm"]["attribution"]
    assert "srtm" in prov["elevation"]["api"]
    assert prov["population"]["license"] == "CC BY 4.0"


def test_every_junction_elevation_comes_from_srtm_cache(built):
    inp, zones, meta = built
    elev = json.loads((SOURCES / "dharwad_saptapur" / "elevation.json").read_text())["points"]
    nodes, _, _ = geometry(AREAS["dharwad_saptapur"])
    m = HydraulicModel.from_files(inp, zones)
    for nid, osm_ref in ((k, v["osm_ref"]) for k, v in meta["nodes"].items()):
        assert m.wn.get_node(nid).elevation == pytest.approx(elev[key_of(nodes[osm_ref])], abs=0.01)


def test_population_matches_worldpop_total(built):
    _, _, meta = built
    pop = json.loads((SOURCES / "dharwad_saptapur" / "population.json").read_text())
    total = bbox_population(pop, AREAS["dharwad_saptapur"].bbox)
    assert sum(n["population"] for n in meta["nodes"].values()) == pytest.approx(total, rel=0.01)


def test_zones_contiguous_balanced_and_unique_codes(built):
    inp, zones, meta = built
    m = HydraulicModel.from_files(inp, zones)
    g = m.wn.to_graph().to_undirected()
    assert len(meta["zones"]) == 8
    for z in meta["zones"].values():
        sub = g.subgraph(z["nodes"])
        import networkx as nx
        assert nx.is_connected(sub), z["name"]
        assert 5 <= len(z["nodes"]) <= 40
    codes = [n["street_code"] for n in meta["nodes"].values()]
    assert len(codes) == len(set(codes)) and all(c.startswith("sp-") for c in codes)


def test_manual_baseline_inequitable_and_optimizer_improves_within_budget(built):
    inp, zones, _ = built
    m = HydraulicModel.from_files(inp, zones)
    base = result_metrics(m.simulate(manual_baseline(m)))
    assert base["min_zone_s"] < 0.4 and base["dry_nodes"] > 5
    out = Optimizer(m, cfg=OptimizeConfig()).run(manual_baseline(m))
    assert out["elapsed_s"] < 60
    assert out["metrics"]["jain_w"] > base["jain_w"] + 0.15
    assert out["metrics"]["min_zone_s"] > base["min_zone_s"] + 0.2
