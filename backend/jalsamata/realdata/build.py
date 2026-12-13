"""Real-location network builder: Saptapur, Dharwad (Hubballi-Dharwad, Karnataka).

WHAT IS REAL (cached in ``sources/<area>/`` with provenance in SOURCES.md):
  * street geometry, street names and landmarks: OpenStreetMap (ODbL)
  * ground elevation at every junction: SRTM 1-arc-second (30 m) via OpenTopoData
  * residential population: WorldPop 2020 1 km constrained estimate for India

WHAT IS INFERRED (municipal pipe GIS for Dharwad is not public):
  * pipes are assumed to run along streets (standard practice in Indian towns)
  * district metered zones = graph-Voronoi partition of the street graph; streets
    crossing a zone boundary are assumed to carry a closed boundary valve
  * the elevated service reservoir (ESR) location, staging height and inflow
    capacity, the trunk-main routing (shortest street path from ESR to each zone
    inlet) and every pipe diameter / roughness are engineering assumptions
  * per-capita demand uses the CPHEEO 135 lpcd norm, as in the synthetic ward

The result is a *plausible* network on real terrain and real streets. It is not
the Hubballi-Dharwad Municipal Corporation / KUIDFC network and must not be used
to operate real valves.
"""
from __future__ import annotations

import heapq
import json
import math
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path

import wntr

from ..config import DATA_DIR, settings

SOURCES = Path(__file__).resolve().parent / "sources"

PIPE_HIGHWAYS = {"primary", "primary_link", "secondary", "secondary_link", "tertiary", "tertiary_link",
                 "residential", "unclassified", "living_street", "service"}
EXCLUDED_SERVICE = {"parking_aisle", "driveway", "drive-through"}
POI_KEYS = ("amenity", "shop", "leisure", "tourism", "healthcare", "office", "man_made", "historic")

R_EARTH = 6_371_000.0
MERGE_M = 30.0            # junctions closer than this are merged into one model node
COMMERCIAL_MM = [80, 100, 150, 200, 250, 300, 350, 400, 450]


@dataclass
class AreaSpec:
    key: str
    name: str
    city: str
    bbox: tuple[float, float, float, float]       # south, west, north, east
    code_prefix: str                               # prefixes street codes (globally unique)
    n_zones: int = 8
    esr_staging_m: float = 18.0                    # ESR water level above ground (assumed)
    supply_ratio: float = 1.02                     # window supply / daily requirement (matches demo)
    window_min: tuple[int, int] = (5 * 60, 11 * 60)
    desired_fill_h: float = 2.0
    esr_hint: tuple[float, float] | None = None    # (lat, lon); None = highest junction
    notes: list[str] = field(default_factory=list)


AREAS = {
    "dharwad_saptapur": AreaSpec(
        key="dharwad_saptapur", name="Saptapur, Dharwad", city="Hubballi-Dharwad, Karnataka",
        bbox=(15.452, 75.005, 15.461, 75.015), code_prefix="sp",
    ),
}


# ------------------------------------------------------------------ geometry helpers
def hav(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Distance in metres between two (lon, lat) points."""
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * R_EARTH * math.asin(math.sqrt(h))


def poly_len(pts: list[tuple[float, float]]) -> float:
    return sum(hav(pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def key_of(pt: tuple[float, float]) -> str:
    return f"{pt[1]:.6f},{pt[0]:.6f}"  # "lat,lon" as used by the elevation cache


# ------------------------------------------------------------------ OSM parsing
# landmark kinds a valveman or resident would navigate by, most recognisable first
LANDMARK_KINDS = ["place_of_worship", "school", "college", "university", "hospital", "courthouse",
                  "townhall", "police", "post_office", "park", "stadium", "sports_centre", "marketplace",
                  "library", "bus_station", "fire_station", "clinic", "bank"]


def _kind(t: dict) -> str:
    return next((t[k] for k in POI_KEYS if k in t), "other")


def parse_osm(path: Path, bbox) -> tuple[dict, list, list]:
    """Return (node coords, street ways, named POIs) clipped to bbox."""
    s, w, n, e = bbox
    root = ET.parse(path).getroot()
    coords = {nd.get("id"): (float(nd.get("lon")), float(nd.get("lat"))) for nd in root.iter("node")}
    inside = {k for k, (lon, lat) in coords.items() if s <= lat <= n and w <= lon <= e}
    ways, pois = [], []
    for nd in root.iter("node"):
        t = {x.get("k"): x.get("v") for x in nd.iter("tag")}
        if t.get("name") and any(k in t for k in POI_KEYS) and nd.get("id") in inside:
            pois.append({"name": t["name"], "lonlat": coords[nd.get("id")], "kind": _kind(t)})
    for way in root.iter("way"):
        t = {x.get("k"): x.get("v") for x in way.iter("tag")}
        refs = [x.get("ref") for x in way.iter("nd")]
        hw = t.get("highway")
        if hw in PIPE_HIGHWAYS and t.get("service") not in EXCLUDED_SERVICE and t.get("area") != "yes":
            ways.append({"id": way.get("id"), "highway": hw, "name": t.get("name"), "refs": refs})
        elif t.get("name") and any(k in t for k in POI_KEYS):
            pts = [coords[r] for r in refs if r in coords]
            if pts:
                c = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
                if s <= c[1] <= n and w <= c[0] <= e:
                    pois.append({"name": t["name"], "lonlat": c, "kind": _kind(t)})
    return {k: coords[k] for k in inside}, ways, pois


# ------------------------------------------------------------------ street graph
@dataclass
class Edge:
    u: str
    v: str
    pts: list           # polyline (lon, lat) from u to v
    names: Counter
    length: float


def street_graph(coords: dict, ways: list) -> tuple[dict, list[Edge]]:
    """Simplified street graph: largest component, chains contracted, close junctions merged."""
    adj: dict[str, dict[str, Counter]] = defaultdict(dict)
    for way in ways:
        refs = way["refs"]
        for a, b in zip(refs, refs[1:]):
            if a in coords and b in coords and a != b:
                adj[a].setdefault(b, Counter())
                adj[b].setdefault(a, Counter())
                if way["name"]:
                    adj[a][b][way["name"]] += 1
                    adj[b][a][way["name"]] += 1
    # largest connected component
    seen, best = set(), set()
    for start in adj:
        if start in seen:
            continue
        comp, stack = set(), [start]
        while stack:
            x = stack.pop()
            if x in comp:
                continue
            comp.add(x)
            stack.extend(y for y in adj[x] if y not in comp)
        seen |= comp
        if len(comp) > len(best):
            best = comp
    adj = {k: {j: c for j, c in v.items() if j in best} for k, v in adj.items() if k in best}

    def contract(adj, pos):
        keyn = {k for k, v in adj.items() if len(v) != 2}
        if not keyn:
            keyn = {next(iter(adj))}
        edges, used = [], set()
        for a in sorted(keyn):
            for b0 in sorted(adj[a]):
                if (a, b0) in used:
                    continue
                path, names, prev, cur = [a], Counter(adj[a][b0]), a, b0
                used.add((a, b0))
                while cur not in keyn:
                    path.append(cur)
                    nxt = [y for y in adj[cur] if y != prev][0]
                    names.update(adj[cur][nxt])
                    used.add((cur, nxt))
                    prev, cur = cur, nxt
                used.add((cur, prev))
                path.append(cur)
                pts = [pos[p] for p in path]
                edges.append(Edge(a, cur, pts, names, poly_len(pts)))
        return keyn, edges

    pos = dict(coords)
    keyn, edges = contract(adj, pos)
    # merge clusters of junctions joined by short edges (roundabouts, offset T-junctions)
    parent = {k: k for k in keyn}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for e in edges:
        if e.length < MERGE_M and e.u != e.v:
            ra, rb = find(e.u), find(e.v)
            if ra != rb:
                parent[max(ra, rb)] = min(ra, rb)
    members = defaultdict(list)
    for k in keyn:
        members[find(k)].append(k)
    for r, ms in members.items():
        pos[r] = (sum(pos[m][0] for m in ms) / len(ms), sum(pos[m][1] for m in ms) / len(ms))
    best_edge: dict[tuple, Edge] = {}
    for e in edges:
        a, b = find(e.u), find(e.v)
        if a == b:
            continue
        pts = [pos[a]] + e.pts[1:-1] + [pos[b]]
        ne = Edge(a, b, pts, e.names, poly_len(pts))
        k = tuple(sorted((a, b)))
        if k not in best_edge or ne.length < best_edge[k].length:
            best_edge[k] = ne
    # re-contract degree-2 nodes created by the merge
    adj2: dict[str, dict[str, Edge]] = defaultdict(dict)
    for e in best_edge.values():
        adj2[e.u][e.v] = e
        adj2[e.v][e.u] = e.__class__(e.v, e.u, list(reversed(e.pts)), e.names, e.length)
    changed = True
    while changed:
        changed = False
        for x in sorted(adj2):
            nb = list(adj2[x])
            if len(nb) == 2 and nb[0] != nb[1] and nb[1] not in adj2[nb[0]]:
                a, b = nb
                ea, eb = adj2[a][x], adj2[x][b]
                pts = ea.pts + eb.pts[1:]
                ne = Edge(a, b, pts, ea.names + eb.names, ea.length + eb.length)
                del adj2[a][x], adj2[b][x], adj2[x]
                adj2[a][b] = ne
                adj2[b][a] = Edge(b, a, list(reversed(pts)), ne.names, ne.length)
                changed = True
                break
    nodes = {k: pos[k] for k in adj2}
    out, done = [], set()
    for a in sorted(adj2):
        for b, e in sorted(adj2[a].items()):
            if (b, a) not in done:
                done.add((a, b))
                out.append(e)
    return nodes, out


def dijkstra(adj: dict, sources: dict[str, int]) -> tuple[dict, dict, dict]:
    dist, label, prev = {}, {}, {}
    pq = [(0.0, s, lab) for s, lab in sources.items()]
    heapq.heapify(pq)
    while pq:
        d, x, lab = heapq.heappop(pq)
        if x in dist:
            continue
        dist[x], label[x] = d, lab
        for y, e in adj[x].items():
            if y not in dist:
                nd = d + e.length
                heapq.heappush(pq, (nd, y, lab))
                if y not in prev or nd < prev[y][1]:
                    prev[y] = (x, nd)
    return dist, label, {k: v[0] for k, v in prev.items()}


def dijkstra_off(adj: dict, seeds: list[str], offs: list[float]):
    dist, label = {}, {}
    pq = [(offs[i], s, i) for i, s in enumerate(seeds)]
    heapq.heapify(pq)
    while pq:
        d, x, lab = heapq.heappop(pq)
        if x in dist:
            continue
        dist[x], label[x] = d, lab
        for y, e in adj[x].items():
            if y not in dist:
                heapq.heappush(pq, (d + e.length, y, lab))
    return dist, label, None


def snap_diam(q_m3s: float, v: float, minimum: int) -> int:
    d_mm = math.sqrt(4 * max(q_m3s, 0) / (math.pi * v)) * 1000
    return next((c for c in COMMERCIAL_MM if c >= max(d_mm, minimum)), COMMERCIAL_MM[-1])


def valve_turns(d_mm: int) -> int:
    return 8 if d_mm <= 100 else 10 if d_mm <= 150 else 12 if d_mm <= 200 else 14


# ------------------------------------------------------------------ build
def load_sources(spec: AreaSpec) -> tuple[Path, dict, dict]:
    d = SOURCES / spec.key
    elev = json.loads((d / "elevation.json").read_text())
    pop = json.loads((d / "population.json").read_text())
    return d / "map.osm", elev, pop


def geometry(spec: AreaSpec):
    osm = SOURCES / spec.key / "map.osm"
    coords, ways, pois = parse_osm(osm, spec.bbox)
    nodes, edges = street_graph(coords, ways)
    return nodes, edges, pois


def bbox_population(pop: dict, bbox) -> float:
    """Area-weighted WorldPop total over the bbox (cells are lon/lat aligned)."""
    s, w, n, e = bbox
    tot = 0.0
    for c in pop["cells"]:
        cs, cw, cn, ce = c["bounds"]
        ox = max(0.0, min(e, ce) - max(w, cw)) / (ce - cw)
        oy = max(0.0, min(n, cn) - max(s, cs)) / (cn - cs)
        tot += c["population"] * ox * oy
    return tot


def cell_density(pop: dict, lonlat) -> float:
    for c in pop["cells"]:
        cs, cw, cn, ce = c["bounds"]
        if cs <= lonlat[1] < cn and cw <= lonlat[0] < ce:
            return c["population"]
    return 0.0


def build(key: str = "dharwad_saptapur", out_dir: Path = DATA_DIR) -> tuple[Path, Path]:
    spec = AREAS[key]
    _, elev, pop = load_sources(spec)
    nodes, edges, pois = geometry(spec)
    missing = [n for n, p in nodes.items() if key_of(p) not in elev["points"]]
    if missing:
        raise RuntimeError(f"{len(missing)} junctions lack cached SRTM elevations; run "
                           f"`python -m jalsamata.realdata.fetch {key}` (network access needed)")
    z_of = {n: float(elev["points"][key_of(p)]) for n, p in nodes.items()}
    adj: dict[str, dict[str, Edge]] = defaultdict(dict)
    for e in edges:
        adj[e.u][e.v] = e
        adj[e.v][e.u] = Edge(e.v, e.u, list(reversed(e.pts)), e.names, e.length)

    # ---- ESR at the highest junction (or hint); no water tank is mapped in OSM here
    if spec.esr_hint:
        lat, lon = spec.esr_hint
        esr_node = min(nodes, key=lambda n: hav(nodes[n], (lon, lat)))
    else:
        esr_node = max(sorted(nodes), key=lambda n: z_of[n])

    # ---- zones: farthest-point seeds + Lloyd iterations of a graph-Voronoi partition
    order = sorted(nodes)
    seeds = [max(order, key=lambda n: hav(nodes[n], nodes[esr_node]))]
    while len(seeds) < spec.n_zones:
        seeds.append(max(order, key=lambda n: min(hav(nodes[n], nodes[s]) for s in seeds)))
    # population-balanced, contiguous zones: additively weighted graph-Voronoi
    # (offset_i grows while zone i is over target; additive offsets keep cells connected)
    w_node = {n: sum(e.length for e in adj[n].values()) for n in order}  # frontage proxy
    target = sum(w_node.values()) / spec.n_zones
    mean_edge = sum(e.length for e in edges) / len(edges)
    offs = [0.0] * len(seeds)
    for _ in range(200):
        _, label, _ = dijkstra_off(adj, seeds, offs)
        load = [0.0] * len(seeds)
        for n in order:
            load[label[n]] += w_node[n]
        worst = max(abs(x / target - 1) for x in load)
        if worst < 0.2:
            break
        offs = [o + 0.5 * mean_edge * (x / target - 1) for o, x in zip(offs, load)]
    _, label, _ = dijkstra_off(adj, seeds, offs)

    # zone letters ordered by street distance from the ESR (A = head end)
    dist_esr, _, prev_esr = dijkstra(adj, {esr_node: 0})
    inlet = {}
    for i in range(len(seeds)):
        cell = [n for n in order if label[n] == i]
        inlet[i] = min(cell, key=lambda n: dist_esr[n])
    zorder = sorted(range(len(seeds)), key=lambda i: dist_esr[inlet[i]])
    letter = {i: chr(ord("A") + k) for k, i in enumerate(zorder)}

    # ---- population: WorldPop bbox total spread by street frontage x local cell density
    total_pop = bbox_population(pop, spec.bbox)
    frontage = defaultdict(float)
    for e in edges:  # boundary streets are served from both sides as well
        frontage[e.u] += e.length / 2
        frontage[e.v] += e.length / 2
    wts = {n: frontage[n] * max(cell_density(pop, nodes[n]), 1.0) for n in order}
    wsum = sum(wts.values())
    popn = {n: max(5, round(total_pop * wts[n] / wsum)) for n in order}

    # ---- names
    def nearest_poi(pt, max_m=400):
        near = [p for p in pois if hav(pt, p["lonlat"]) <= max_m]
        marks = [p for p in near if p["kind"] in LANDMARK_KINDS] or near
        best = min(marks, key=lambda p: hav(pt, p["lonlat"]), default=None)
        if best and hav(pt, best["lonlat"]) <= max_m:
            return best["name"], hav(pt, best["lonlat"])
        return None, None

    def street_name(n):
        c = Counter()
        for e in adj[n].values():
            c.update(e.names)
        if c:
            return c.most_common(1)[0][0]
        poi, _ = nearest_poi(nodes[n], 250)
        return f"Lane near {poi}" if poi else "Unnamed lane"

    # ---- model ids
    ids, counters = {}, defaultdict(int)
    for n in sorted(order, key=lambda n: (letter[label[n]], dist_esr[n])):
        z = letter[label[n]]
        counters[z] += 1
        ids[n] = f"{z}{counters[z]}"

    # ---- distribution pipes: per-zone shortest-path tree from inlet, sized by downstream flow
    q_des = {n: popn[n] * settings.lpcd / 1000.0 / (spec.desired_fill_h * 3600) for n in order}
    wn = wntr.network.WaterNetworkModel()
    wn.options.time.duration = settings.sim_duration_h * 3600
    wn.options.time.hydraulic_timestep = settings.hydraulic_step_s
    wn.options.time.report_timestep = settings.hydraulic_step_s
    wn.options.time.pattern_timestep = 3600
    wn.options.hydraulic.inpfile_units = "LPS"
    wn.options.hydraulic.headloss = "H-W"
    for n in order:
        wn.add_junction(ids[n], base_demand=q_des[n], elevation=round(z_of[n], 2),
                        coordinates=nodes[n])

    meta: dict = {
        "name": f"{spec.name} (real streets & terrain; pipes inferred)",
        "synthetic": False,
        "data_class": "real-geometry-inferred-network",
        "coord_system": "lonlat",
        "area": {"key": spec.key, "name": spec.name, "city": spec.city, "bbox": list(spec.bbox)},
        "zones": {}, "nodes": {}, "valves": {}, "depot": None, "trunk_links": [],
        "provenance": json.loads((SOURCES / spec.key / "provenance.json").read_text()),
    }
    zone_flow = defaultdict(float)
    for i in range(len(seeds)):
        cell = [n for n in order if label[n] == i]
        sub = {n: {m: e for m, e in adj[n].items() if label[m] == i} for n in cell}
        _, _, prv = dijkstra(sub, {inlet[i]: 0})
        down = {n: q_des[n] for n in cell}
        dz = dijkstra(sub, {inlet[i]: 0})[0]
        for n in sorted(cell, key=lambda n: -dz[n]):
            if n in prv:
                down[prv[n]] += down[n]
        zone_flow[i] = down[inlet[i]]
        tree = {(prv[n], n) for n in prv} | {(n, prv[n]) for n in prv}
        for e in edges:
            if label[e.u] == i and label[e.v] == i:
                if (e.u, e.v) in tree:
                    child = e.v if prv.get(e.v) == e.u else e.u
                    d = snap_diam(down[child], 1.5, 80)
                else:
                    d = 80  # loop-closing street main
                lk = f"P_{ids[e.u]}_{ids[e.v]}"
                wn.add_pipe(lk, ids[e.u], ids[e.v], length=round(max(e.length, 5.0), 1),
                            diameter=d / 1000, roughness=100)
                wn.get_link(lk).vertices = [tuple(p) for p in e.pts[1:-1]]

    # ---- source: ESR -> S0 -> SRC (FCV) -> trunk tree along streets to each zone inlet
    total_req = sum(popn.values()) * settings.lpcd
    win_s = (spec.window_min[1] - spec.window_min[0]) * 60
    cap_lps = round(spec.supply_ratio * total_req / win_s, 1)
    esr_pos = nodes[esr_node]
    head = round(z_of[esr_node] + spec.esr_staging_m, 2)
    off = (esr_pos[0] - 0.0004, esr_pos[1] + 0.0003)
    wn.add_reservoir("ESR", base_head=head, coordinates=off)
    wn.add_junction("S0", elevation=round(z_of[esr_node], 2), coordinates=(esr_pos[0] - 0.0002, esr_pos[1] + 0.00015))
    wn.add_pipe("P_ESR", "ESR", "S0", length=40, diameter=0.40, roughness=120)
    tnodes: dict[str, str] = {}

    def tnode(n):
        if n not in tnodes:
            tnodes[n] = f"T{len(tnodes)}"
            wn.add_junction(tnodes[n], elevation=round(z_of[n], 2), coordinates=nodes[n])
        return tnodes[n]

    trunk_down = defaultdict(float)
    for i in range(len(seeds)):
        share = zone_flow[i] / sum(zone_flow.values()) * cap_lps / 1000
        x = inlet[i]
        while x != esr_node:
            p = prev_esr[x]
            trunk_down[(p, x)] += share
            x = p
    wn.add_valve("SRC", "S0", tnode(esr_node), diameter=snap_diam(cap_lps / 1000, 1.0, 150) / 1000,
                 valve_type="FCV", initial_setting=cap_lps / 1000)
    for (p, x), q in sorted(trunk_down.items(), key=lambda kv: dist_esr[kv[0][1]]):
        e = adj[p][x]
        lk = f"PT_{tnode(p)}_{tnode(x)}"
        wn.add_pipe(lk, tnode(p), tnode(x), length=round(max(e.length, 5.0), 1),
                    diameter=snap_diam(q, 1.0, 150) / 1000, roughness=110)
        wn.get_link(lk).vertices = [tuple(pt) for pt in e.pts[1:-1]]
        meta["trunk_links"].append(lk)
    meta["source"] = {"link": "SRC", "capacity_lps": cap_lps, "window_min": list(spec.window_min),
                      "esr_head_m": head, "esr_ground_m": round(z_of[esr_node], 2),
                      "esr_staging_m": spec.esr_staging_m, "assumed": True}
    meta["depot"] = {"node": "S0", "label": "Ward water-works office (assumed at ESR site)",
                     "lonlat": [round(esr_pos[0], 6), round(esr_pos[1], 6)]}

    used_names = set()
    for i in range(len(seeds)):
        z = letter[i]
        cell = [n for n in order if label[n] == i]
        cx = sum(nodes[n][0] for n in cell) / len(cell)
        cy = sum(nodes[n][1] for n in cell) / len(cell)
        cand = sorted((p for p in pois if p["kind"] in LANDMARK_KINDS and p["name"] not in used_names
                       and hav((cx, cy), p["lonlat"]) < 300),
                      key=lambda p: (LANDMARK_KINDS.index(p["kind"]), hav((cx, cy), p["lonlat"])))
        streets = Counter(street_name(n) for n in cell)
        top = next((nm for nm, _ in streets.most_common() if not nm.startswith(("Lane near", "Unnamed"))
                    and nm not in used_names), None)
        zname = (f"Near {cand[0]['name']}" if cand else top) or f"Saptapur sector {z}"
        used_names.add(cand[0]["name"] if cand else zname)
        vid = f"V_{z}"
        d = snap_diam(zone_flow[i] * 0.6, 1.2, 100)
        wn.add_valve(vid, tnode(inlet[i]), ids[inlet[i]], diameter=d / 1000, valve_type="TCV",
                     initial_setting=0.2)
        poi, pd = nearest_poi(nodes[inlet[i]], 400)
        sn = street_name(inlet[i])
        if poi and sn.startswith("Lane near"):
            landmark = f"Lane ~{round(pd, -1):.0f} m from {poi}"
        else:
            landmark = sn + (f", ~{round(pd, -1):.0f} m from {poi}" if poi else "")
        meta["valves"][vid] = {"zone": z, "full_turns": valve_turns(d), "diameter_mm": d,
                               "landmark": landmark,
                               "lonlat": [round(nodes[inlet[i]][0], 6), round(nodes[inlet[i]][1], 6)]}
        zn = sorted(cell, key=lambda n: dist_esr[n])
        meta["zones"][z] = {"name": zname, "valve": vid, "root": ids[inlet[i]], "nodes": [ids[n] for n in zn]}
        for n in zn:
            meta["nodes"][ids[n]] = {
                "zone": z, "population": popn[n], "required_l": popn[n] * settings.lpcd,
                "street_code": f"{spec.code_prefix}-{ids[n].lower()}", "street_name": street_name(n),
                "osm_ref": n,
            }
    meta["zones"] = dict(sorted(meta["zones"].items()))
    meta["summary"] = {
        "junctions": len(order), "street_pipes_km": round(sum(e.length for e in edges
                                                               if label[e.u] == label[e.v]) / 1000, 2),
        "boundary_streets_closed": sum(1 for e in edges if label[e.u] != label[e.v]),
        "trunk_km": round(sum(adj[p][x].length for (p, x) in trunk_down) / 1000, 2),
        "population": sum(popn.values()), "worldpop_bbox_total": round(total_pop),
        "elevation_min_m": round(min(z_of.values()), 1), "elevation_max_m": round(max(z_of.values()), 1),
        "source_capacity_lps": cap_lps,
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    inp = out_dir / f"{key}.inp"
    zones = out_dir / f"{key}.zones.json"
    wntr.network.write_inpfile(wn, str(inp), units="LPS")
    zones.write_text(json.dumps(meta, indent=2))
    return inp, zones


if __name__ == "__main__":
    print(build())
