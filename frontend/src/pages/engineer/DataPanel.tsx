import type { ProvenanceItem, State } from './types'

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-lg bg-canvas px-2.5 py-2">
    <div className="label">{label}</div>
    <div className="num text-sm font-bold">{value}</div>
  </div>
)

function Source({ title, p, href }: { title: string; p?: ProvenanceItem; href: string }) {
  if (!p) return null
  return (
    <li className="rounded-lg border border-line p-2.5">
      <div className="flex items-center justify-between gap-2"><b className="text-xs">{title}</b><span className="chip bg-ok-50 text-ok-700">real data</span></div>
      <div className="mt-1 text-[11px] leading-relaxed text-ink-2">
        {p.dataset && <div>{p.dataset}</div>}
        <div>{p.attribution} · licence {p.license}</div>
        <div className="num text-ink-3">retrieved {p.retrieved.slice(0, 10)}{p.doi ? ` · doi ${p.doi}` : ''}</div>
        <a className="text-water-700 underline" href={href} target="_blank" rel="noreferrer">{(p.url ?? p.api ?? href).replace(/^https?:\/\//, '').slice(0, 60)}</a>
      </div>
    </li>
  )
}

/** What is real, what is inferred, and where every input came from. */
export function DataPanel({ state }: { state: State }) {
  const n = state.network
  if (n.data_class !== 'real-geometry-inferred-network') {
    return (
      <div className="space-y-3 text-xs leading-relaxed text-ink-2">
        <p><b className="text-ink">{n.name}</b> is a <b>synthetic</b> demonstration network: geometry, elevations, populations, pipe properties and resident reports are generated to reproduce typical head-end / tail-end inequity. It is not a survey of any real place; its map coordinates are only a display anchor.</p>
        <p>Switch to <b>Saptapur, Dharwad</b> in the header to see a network built on real OpenStreetMap streets, SRTM terrain and WorldPop population.</p>
        <Imagery />
      </div>
    )
  }
  const s = n.summary!
  const pv = n.provenance ?? {}
  const src = state.source
  return (
    <div className="space-y-3 text-xs">
      <div>
        <div className="label">{n.area?.city}</div>
        <div className="text-sm font-bold">{n.area?.name}</div>
        <p className="mt-1 leading-relaxed text-ink-2">Real streets, terrain and population; <b>the pipe network is inferred</b>. Dharwad’s municipal pipe GIS is not public, so mains are laid along mapped streets and sized by engineering rules. Use it to explore scheduling on realistic geography — not to operate real valves.</p>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <Stat label="Streets (junctions)" value={String(s.junctions)} />
        <Stat label="Street mains" value={`${s.street_pipes_km} km`} />
        <Stat label="Trunk main" value={`${s.trunk_km} km`} />
        <Stat label="Population" value={s.population.toLocaleString('en-IN')} />
        <Stat label="Ground" value={`${s.elevation_min_m}–${s.elevation_max_m} m`} />
        <Stat label="Source cap." value={`${s.source_capacity_lps} L/s`} />
      </div>
      <div>
        <div className="label mb-1">Real inputs</div>
        <ul className="space-y-1.5">
          <Source title="Streets, names, landmarks" p={pv.osm} href="https://www.openstreetmap.org/copyright" />
          <Source title="Ground elevation at every junction" p={pv.elevation} href="https://www.opentopodata.org/datasets/srtm/" />
          <Source title="Residential population" p={pv.population} href="https://www.worldpop.org" />
        </ul>
      </div>
      <div>
        <div className="label mb-1">Inferred / assumed (not real data)</div>
        <ul className="list-disc space-y-0.5 pl-4 leading-relaxed text-ink-2">
          <li>Pipes follow streets; diameters sized for ≈1.5 m/s at design flow (min 80 mm), Hazen-Williams C = 100 (street) / 110 (trunk).</li>
          <li>ESR at the highest junction ({src.esr_ground_m} m), water level {src.esr_staging_m} m above ground → head {src.esr_head_m} m. No water tank is mapped in OpenStreetMap here.</li>
          <li>Inflow capped at {src.capacity_lps} L/s for {(src.window_min[1] - src.window_min[0]) / 60} h ≈ the daily requirement (same supply ratio as the synthetic ward).</li>
          <li>8 zones from a population-balanced partition of the street graph; {s.boundary_streets_closed} streets crossing a zone boundary assumed to have a closed boundary valve.</li>
          <li>Trunk main routed along the shortest street path from the ESR to each zone inlet.</li>
          <li>Population: WorldPop 1 km total for the area ({s.worldpop_bbox_total.toLocaleString('en-IN')}), spread over streets by frontage; 135 lpcd (CPHEEO norm); 100% piped coverage.</li>
          <li>SRTM is a 30 m surface model: it includes some building/tree height bias (±5–10 m locally).</li>
          <li>Valveman names, routes and resident reports in the demo are synthetic.</li>
        </ul>
      </div>
      <Imagery />
    </div>
  )
}

function Imagery() {
  return (
    <div>
      <div className="label mb-1">Basemap credits</div>
      <p className="leading-relaxed text-ink-3">Satellite: Esri World Imagery (Esri, Maxar, Earthstar Geographics). Sentinel-2 cloudless 2021 by EOX IT Services GmbH (contains modified Copernicus Sentinel data). Streets © OpenStreetMap contributors. 3D terrain: Mapzen terrain tiles on AWS Open Data. Basemaps need internet; the network layers do not.</p>
    </div>
  )
}
