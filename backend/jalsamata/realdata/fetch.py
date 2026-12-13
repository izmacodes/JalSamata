"""Download and cache the real input data for an area (network access required).

    python -m jalsamata.realdata.fetch dharwad_saptapur --worldpop /path/to/ind_ppp_2020_1km_Aggregated_UNadj.tif

* OpenStreetMap: official API ``/api/0.6/map`` for the bbox (ODbL).
* SRTM 30 m: OpenTopoData public API (``srtm30m`` dataset), 100 points/request, 1 request/s.
* WorldPop: the 1 km India 2020 GeoTIFF is read locally (download it from
  https://data.worldpop.org/GIS/Population/Global_2000_2020_1km/2020/IND/ind_ppp_2020_1km_Aggregated.tif first); only the cells overlapping
  the bbox are stored.

Everything is written to ``sources/<area>/`` so ``build.py`` runs offline and
reproducibly afterwards. A generic client name is sent as User-Agent.
"""
from __future__ import annotations

import argparse
import json
import time
import urllib.request
from datetime import datetime, timezone

from .build import AREAS, SOURCES, geometry, key_of

UA = {"User-Agent": "JalSamata-research/0.1"}


def _get(url: str, timeout: int = 60) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def fetch_osm(spec, out):
    s, w, n, e = spec.bbox
    url = f"https://api.openstreetmap.org/api/0.6/map?bbox={w},{s},{e},{n}"
    (out / "map.osm").write_bytes(_get(url, 120))
    return url


def fetch_elevations(spec, out):
    path = out / "elevation.json"
    cache = json.loads(path.read_text()) if path.exists() else {"dataset": "srtm30m", "points": {}}
    nodes, _, _ = geometry(spec)
    todo = sorted({key_of(p) for p in nodes.values()} - set(cache["points"]))
    for i in range(0, len(todo), 100):
        batch = todo[i:i + 100]
        data = json.loads(_get("https://api.opentopodata.org/v1/srtm30m?locations=" + "|".join(batch)))
        if data.get("status") != "OK":
            raise RuntimeError(f"OpenTopoData error: {data}")
        for k, r in zip(batch, data["results"]):
            if r["elevation"] is None:
                raise RuntimeError(f"no SRTM elevation at {k}")
            cache["points"][k] = r["elevation"]
        time.sleep(1.1)
    path.write_text(json.dumps(cache, indent=1, sort_keys=True))
    return len(todo)


def fetch_worldpop(spec, out, tif):
    import rasterio  # optional dependency, only needed here
    from rasterio.windows import Window

    s, w, n, e = spec.bbox
    with rasterio.open(tif) as ds:
        r0, c0 = ds.index(w, n)
        r1, c1 = ds.index(e, s)
        win = Window(c0, r0, c1 - c0 + 1, r1 - r0 + 1)
        arr = ds.read(1, window=win)
        tr = ds.window_transform(win)
        cells = []
        for r in range(arr.shape[0]):
            for c in range(arr.shape[1]):
                west, north = tr * (c, r)
                east, south = tr * (c + 1, r + 1)
                if east <= w or west >= e or north <= s or south >= n:
                    continue
                v = float(arr[r, c])
                if v < 0 or v == ds.nodata:
                    continue
                cells.append({"bounds": [south, west, north, east], "population": round(v, 1)})
    (out / "population.json").write_text(json.dumps({"dataset": "WorldPop 2020 1 km aggregated (ind_ppp_2020_1km_Aggregated)",
                                                     "file": str(tif).split("/")[-1], "cells": cells}, indent=1))
    return len(cells)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("area", choices=sorted(AREAS))
    ap.add_argument("--worldpop", help="local WorldPop India 1 km GeoTIFF")
    ap.add_argument("--skip-osm", action="store_true")
    a = ap.parse_args()
    spec = AREAS[a.area]
    out = SOURCES / spec.key
    out.mkdir(parents=True, exist_ok=True)
    prov_path = out / "provenance.json"
    prov = json.loads(prov_path.read_text()) if prov_path.exists() else {}
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    if not a.skip_osm:
        prov["osm"] = {"url": fetch_osm(spec, out), "retrieved": now,
                       "license": "ODbL 1.0", "attribution": "© OpenStreetMap contributors"}
    n = fetch_elevations(spec, out)
    prov["elevation"] = {"api": "https://api.opentopodata.org/v1/srtm30m", "dataset": "SRTM GL1 (30 m)",
                         "retrieved": now, "new_points": n,
                         "attribution": "NASA SRTM via OpenTopoData", "license": "public domain"}
    if a.worldpop:
        prov["population"] = {"dataset": "WorldPop 2020 1 km aggregated, India (ind_ppp_2020_1km_Aggregated.tif)", "cells": fetch_worldpop(spec, out, a.worldpop),
                              "retrieved": now, "license": "CC BY 4.0",
                              "attribution": "WorldPop (www.worldpop.org), University of Southampton",
                              "url": "https://data.worldpop.org/GIS/Population/Global_2000_2020_1km/2020/IND/"
                                     "ind_ppp_2020_1km_Aggregated.tif"}
    prov_path.write_text(json.dumps(prov, indent=2))
    print(json.dumps(prov, indent=2))


if __name__ == "__main__":
    main()
