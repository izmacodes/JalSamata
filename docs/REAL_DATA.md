# Real-location network: Saptapur, Dharwad

JalSamata ships a second network next to the synthetic demo ward. It is built on **real public geodata** for a ~1 km² dense residential area of Dharwad (Hubballi-Dharwad, Karnataka). Its **pipe network is inferred**, because Hubballi-Dharwad's municipal pipe GIS is not public.

| | |
|---|---|
| Area | Saptapur and surroundings, Dharwad. Bounding box S 15.452, W 75.005, N 15.461, E 75.015 |
| Data class | `real-geometry-inferred-network` (shown in the UI as **REAL STREETS · INFERRED PIPES**) |
| Size | 119 street junctions · 13.0 km street mains · 2.35 km trunk main · 8 zones · 15,468 residents |
| Terrain | 711–748 m ground (37 m relief) |
| Builder | `backend/jalsamata/realdata/build.py` (offline, deterministic) |
| Fetcher | `backend/jalsamata/realdata/fetch.py` (network needed; re-run only to refresh data) |
| Cached inputs | `backend/jalsamata/realdata/sources/dharwad_saptapur/` (committed) |

## What is real

| Input | Source | Licence / attribution | Used for |
|---|---|---|---|
| Streets, street names, landmarks (temples, schools, hospitals, …) | OpenStreetMap, official API `/api/0.6/map` for the bbox, retrieved 2026-12-13 (`map.osm`) | ODbL 1.0, © OpenStreetMap contributors | Pipe routing, street names on the resident page, valve landmarks, zone names |
| Ground elevation at each of the 119 junctions | SRTM GL1 30 m via the OpenTopoData public API (`srtm30m`), retrieved 2026-12-13 (`elevation.json`) | NASA SRTM, public domain | Junction elevations, so pressure differences come from real terrain |
| Residential population | WorldPop 2020 1 km aggregated, India (`ind_ppp_2020_1km_Aggregated.tif`); only the 4 cells overlapping the bbox are stored (`population.json`) | CC BY 4.0, WorldPop / University of Southampton | Area total (15,470), spread over streets |
| Basemaps (display only) | Esri World Imagery; EOX Sentinel-2 cloudless 2021; OSM raster tiles; Mapzen terrain tiles on AWS (3D) | Attribution shown on the map and in the Data tab | Visual context only, never used in calculations |

## What is inferred or assumed (not real data)

1. **Pipes follow streets.** Every mapped drivable street (`highway` = primary…residential, unclassified, living_street, service; `busway` BRTS lanes and footways excluded) inside the bbox carries one main. Only the largest connected street component is used. Junctions closer than 30 m are merged and chains of degree-2 nodes are contracted. Pipes keep the street polyline as EPANET vertices.
2. **ESR (source).** No water tank is mapped in OSM here, so the elevated service reservoir is placed at the highest junction (748 m). Its water level is assumed 18 m above ground, giving a head of 766 m.
3. **Inflow.** The source FCV is capped at 98.6 L/s during 05:00–11:00. That supplies 1.02× the daily requirement, the same supply ratio as the synthetic ward.
4. **Zones.** There are 8 district zones from a population-balanced, additively weighted graph-Voronoi partition of the street graph, which makes the zones contiguous by construction. The 40 streets that cross a zone boundary are assumed to carry a closed boundary valve and are not modelled as pipes. Zones are lettered A–H by street distance from the ESR. Each is named after the most recognisable OSM landmark near its centre.
5. **Trunk main.** Each zone gets a trunk following the shortest street path from the ESR to its inlet (the zone junction nearest the ESR), with one throttle-control valve per zone at the inlet.
6. **Pipe sizes.**
   - Distribution: sized for ≈1.5 m/s at design flow on a shortest-path tree from the inlet, minimum 80 mm; loop-closing streets 80 mm; Hazen-Williams C = 100.
   - Trunk: sized for 1.0 m/s at its share of source capacity, minimum 150 mm; C = 110.
   - Valve turns follow diameter (8–14).
7. **Demand.**
   - Population: the WorldPop area-weighted bbox total, spread over junctions by street frontage × local cell density.
   - Per-capita: 135 lpcd (CPHEEO norm).
   - Coverage: 100% piped.
   - Desired flow: the daily requirement delivered in 2 h at full pressure, matching the synthetic ward.
8. **People.** The valveman names ("Valveman 1 (demo)", vm3 / vm4), routes and every resident report are synthetic.

## Measured behaviour (simulation, default demand)

| | Manual route-order baseline | Heuristic optimizer |
|---|---|---|
| Weighted Jain J_w | 0.683 | 0.936 |
| Mean satisfaction | 57.5% | 87.8% |
| Worst zone | 24.1% (zone D) | 62.9% |
| Dry streets (S < 10%) | 19 of 119 | 2 |
| Run time | — | 10.2–11.4 s, 87 EPANET simulations (converged) |

The run time was measured both from `scripts/build_demo_cache.py` and through the browser (optimize → draft). A single 24 h EPANET simulation takes about 0.15 s.

## Limitations

- **This is not the HDMC / KUIDFC network.** Real pipe alignments, diameters, ages, ESR locations, inflows and zone boundaries are unknown. The real network may differ substantially. Do not use these results to operate valves.
- **SRTM is a surface model at 30 m.** Buildings and trees can bias heights by about ±5–10 m locally, and its absolute accuracy is a few metres.
- **WorldPop is a 2020 modelled estimate at 1 km.** The street-level split is a proxy (frontage × cell density), not a census.
- **OSM coverage is incomplete.** Of 143 highway ways in the extract, only 11 carry a name. Unnamed lanes are labelled "Lane near <landmark>" or "Unnamed lane".
- **Results are simulation outputs, not field measurements.**

## Refreshing or adding an area

```bash
cd backend
# WorldPop raster (19 MB): https://data.worldpop.org/GIS/Population/Global_2000_2020_1km/2020/IND/ind_ppp_2020_1km_Aggregated.tif
.venv/bin/pip install -r requirements-realdata.txt
PYTHONPATH=. .venv/bin/python -m jalsamata.realdata.fetch dharwad_saptapur --worldpop /path/to/ind_ppp_2020_1km_Aggregated.tif
PYTHONPATH=. .venv/bin/python -m jalsamata.realdata.build          # writes data/dharwad_saptapur.{inp,zones.json}
PYTHONPATH=. .venv/bin/python scripts/build_demo_cache.py          # refreshes cached optimized schedules
```

To add another area, add an `AreaSpec` to `AREAS` in `build.py` (bbox, street-code prefix) and the key to `REAL_AREAS` in `seed.py`, then run the fetcher. The fetcher sends a generic User-Agent and respects OpenTopoData's 1 request/s limit.
