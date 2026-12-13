import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MLMap, MapLayerMouseEvent } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
// MapLibre resolves its worker relative to its own module; bundling breaks that,
// so ship the self-contained worker as an asset and point MapLibre at it.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useEffect, useMemo, useRef, useState } from 'react'
import { BANDS, bandColor, fmtMin, pct } from '../../lib/format'
import type { Focus } from './context'
import type { ReportT, SimBlock, State, TankerT, VmRoute } from './types'

maplibregl.setWorkerUrl(workerUrl)

const ROUTE_COLORS = ['#7a3fb0', '#0f8a8a'] // route lines (identity) — distinct from status bands

export type Basemap = 'none' | 'streets' | 'satellite' | 'sentinel'
export type ColorMode = 'satisfaction' | 'pressure' | 'elevation'
const BASEMAPS: { id: Basemap; label: string; title: string }[] = [
  { id: 'none', label: 'Schematic', title: 'No basemap: network only (works offline)' },
  { id: 'streets', label: 'Streets', title: 'OpenStreetMap raster tiles (internet required)' },
  { id: 'satellite', label: 'Satellite', title: 'Esri World Imagery, sub-metre aerial/satellite mosaic (internet required)' },
  { id: 'sentinel', label: 'Sentinel-2', title: 'EOX Sentinel-2 cloudless 2021, 10 m (internet required)' },
]
// sequential single-hue ramps (light → dark) for magnitudes
const RAMPS: Record<'pressure' | 'elevation', [string, string]> = {
  pressure: ['#dcecfb', '#0b3d70'],
  elevation: ['#f6e7cf', '#6b3d12'],
}
const mix = (a: string, b: string, t: number) => {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16)), pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16))
  return '#' + pa.map((v, i) => Math.round(v + (pb[i] - v) * Math.min(1, Math.max(0, t))).toString(16).padStart(2, '0')).join('')
}
/** Convex hull (monotone chain) pushed outwards from its centroid: a readable zone outline. */
function hull(pts: [number, number][], pad: number): [number, number][] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (p.length < 3) {
    const [x, y] = p[0]
    return [[x - pad, y - pad], [x + pad, y - pad], [x + pad, y + pad], [x - pad, y + pad], [x - pad, y - pad]]
  }
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lo: [number, number][] = [], up: [number, number][] = []
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q) }
  for (const q of [...p].reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q) }
  const h = [...lo.slice(0, -1), ...up.slice(0, -1)]
  const cx = h.reduce((a, q) => a + q[0], 0) / h.length, cy = h.reduce((a, q) => a + q[1], 0) / h.length
  const out = h.map(([x, y]) => {
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1
    return [x + (dx / d) * pad, y + (dy / d) * pad] as [number, number]
  })
  return [...out, out[0]]
}

type Props = {
  state: State
  plan: SimBlock | null
  timeIdx: number
  reports: ReportT[]
  routes: VmRoute[]
  tankers: TankerT[]
  selectedZone: string | null
  onSelectZone: (z: string | null) => void
  focus?: Focus | null
}

export function MapView({ state, plan, timeIdx, reports, routes, tankers, selectedZone, onSelectZone, focus }: Props) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MLMap | null>(null)
  const markers = useRef<maplibregl.Marker[]>([])
  const [ready, setReady] = useState(false)
  const real = state.network.data_class === 'real-geometry-inferred-network'
  const [layers, setLayers] = useState({ reports: true, routes: true })
  const [basemap, setBasemap] = useState<Basemap>(real ? 'satellite' : 'none')
  const [terrain, setTerrain] = useState(false)
  const [colorMode, setColorMode] = useState<ColorMode>('satisfaction')
  const imagery = basemap === 'satellite' || basemap === 'sentinel'
  const [hover, setHover] = useState<{ x: number; y: number; html: string } | null>(null)

  const elevRange = useMemo<[number, number]>(() => {
    const es = state.nodes.map((n) => n.elevation)
    return [Math.min(...es), Math.max(...es)]
  }, [state.nodes])
  const bounds = useMemo(() => {
    const b = new maplibregl.LngLatBounds()
    state.nodes.forEach((n) => b.extend([n.lon, n.lat]))
    b.extend(state.depot.lonlat)
    return b
  }, [state.nodes, state.depot])

  // init map once
  useEffect(() => {
    if (!el.current || map.current) return
    const m = new maplibregl.Map({
      container: el.current,
      style: {
        version: 8,
        sources: {
          osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' },
          esri: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community' },
          s2: { type: 'raster', tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2021_3857/default/g/{z}/{y}/{x}.jpg'], tileSize: 256, maxzoom: 15, attribution: '<a href="https://s2maps.eu">Sentinel-2 cloudless 2021</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2021)' },
          dem: { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 14, encoding: 'terrarium', attribution: 'Terrain: Mapzen terrain tiles (AWS Open Data; SRTM and others)' },
        },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': '#f6f9fb' } },
          { id: 'osm', type: 'raster', source: 'osm', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.55, 'raster-saturation': -0.7 } },
          { id: 'esri', type: 'raster', source: 'esri', layout: { visibility: 'none' }, paint: { 'raster-saturation': -0.15 } },
          { id: 's2', type: 'raster', source: 's2', layout: { visibility: 'none' } },
          { id: 'hillshade', type: 'hillshade', source: 'dem', layout: { visibility: 'none' }, paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#1d2b36' } },
        ],
      },
      bounds,
      fitBoundsOptions: { padding: (el.current.clientWidth < 640 ? { top: 90, bottom: 20, left: 20, right: 20 } : { top: 60, bottom: 30, left: 210, right: 60 }) },
      attributionControl: { compact: true },
      maxPitch: 70,
    })
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    m.on('load', () => {
      const empty = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection
      for (const id of ['zones', 'pipes', 'nodes', 'valves', 'reports', 'routes', 'tankers', 'depot']) m.addSource(id, { type: 'geojson', data: empty })
      m.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': ['case', ['get', 'selected'], '#dcecfb', '#eef3f7'], 'fill-opacity': 0.75 } })
      m.addLayer({ id: 'zones-line', type: 'line', source: 'zones', paint: { 'line-color': '#b9c8d6', 'line-width': 1, 'line-dasharray': [3, 2] } })
      m.addLayer({ id: 'pipes', type: 'line', source: 'pipes', layout: { 'line-cap': 'round' }, paint: {
        'line-color': ['case', ['get', 'burst'], '#cf3a32', ['get', 'trunk'], '#5b7489', '#9fb2c3'],
        'line-width': ['interpolate', ['linear'], ['get', 'd'], 80, 1.5, 150, 3, 400, 6.5],
      } })
      m.addLayer({ id: 'routes', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 2.5, 'line-dasharray': [2, 1.5], 'line-opacity': 0.85 } })
      m.addLayer({ id: 'nodes', type: 'circle', source: 'nodes', paint: {
        'circle-color': ['get', 'color'], 'circle-radius': ['interpolate', ['linear'], ['get', 'pop'], 40, 4.5, 150, 6.5, 400, 10],
        'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2,
      } })
      m.addLayer({ id: 'reports', type: 'circle', source: 'reports', paint: {
        'circle-radius': 3.2, 'circle-color': ['match', ['get', 'cat'], 'water_came', '#23935e', 'low_pressure', '#2f86d6', '#cf3a32'],
        'circle-opacity': ['match', ['get', 'status'], 'rejected', 0.25, 'discounted', 0.55, 1], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1,
      } })
      m.addLayer({ id: 'valves', type: 'circle', source: 'valves', paint: {
        'circle-radius': 8, 'circle-color': ['case', ['get', 'open'], '#2f86d6', '#ffffff'], 'circle-stroke-color': '#0f2a43', 'circle-stroke-width': 2.5,
      } })
      m.addLayer({ id: 'tankers', type: 'circle', source: 'tankers', paint: { 'circle-radius': 11, 'circle-color': '#ffffff', 'circle-stroke-color': '#c98112', 'circle-stroke-width': 3 } })
      m.addLayer({ id: 'depot', type: 'circle', source: 'depot', paint: { 'circle-radius': 9, 'circle-color': '#0f2a43', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } })
      setReady(true)
    })
    const tip = (layer: string, fn: (p: Record<string, unknown>) => string) => {
      m.on('mousemove', layer, (e: MapLayerMouseEvent) => {
        const f = e.features?.[0]
        if (!f) return
        m.getCanvas().style.cursor = 'pointer'
        setHover({ x: e.point.x, y: e.point.y, html: fn(f.properties as Record<string, unknown>) })
      })
      m.on('mouseleave', layer, () => { m.getCanvas().style.cursor = ''; setHover(null) })
    }
    tip('nodes', (p) => `<b>${p.name}</b><br/>${p.code} · zone ${p.zone} · pop ${p.pop}<br/>Satisfaction <b>${p.s_label}</b><br/>Pressure ${p.p} m · ground ${p.elev} m`)
    tip('valves', (p) => `<b>${p.label}</b> · zone ${p.zone}<br/>${p.window}<br/>${p.open ? 'OPEN' : 'closed'} at this time`)
    tip('reports', (p) => `<b>${String(p.cat).replace('_', ' ')}</b> · ${p.status}<br/>${p.street}${p.reasons ? `<br/><i>${p.reasons}</i>` : ''}`)
    tip('tankers', (p) => `<b>Tanker drop (estimate)</b><br/>${p.street}<br/>${p.loads} loads · ${p.status}`)
    tip('pipes', (p) => `<b>${p.id}</b> · ${p.d} mm${p.trunk ? ' · trunk main' : ''}${p.burst ? '<br/><b style="color:#cf3a32">isolated (burst)</b>' : ''}`)
    m.on('click', 'zones-fill', (e: MapLayerMouseEvent) => onSelectZone((e.features?.[0]?.properties?.code as string) ?? null))
    map.current = m
    return () => { m.remove(); map.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // static-ish geometry
  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    const bursts = new Set(state.disruptions.filter((d) => d.kind === 'burst').map((d) => d.pipe))
    ;(m.getSource('pipes') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: state.pipes.filter((p) => p.type === 'Pipe').map((p) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: p.coords },
        properties: { id: p.id, d: p.diameter_mm, trunk: p.trunk ?? (p.id.startsWith('PT_') || p.id === 'P_ESR'), burst: bursts.has(p.id) },
      })),
    })
    // zone outlines: padded convex hulls of member streets
    const zf = state.zones.map((z) => {
      const pts = state.nodes.filter((n) => n.zone === z.code).map((n) => [n.lon, n.lat] as [number, number])
      return { type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [hull(pts, 0.00035)] }, properties: { code: z.code, selected: z.code === selectedZone } }
    })
    ;(m.getSource('zones') as GeoJSONSource).setData({ type: 'FeatureCollection', features: zf })
    // valve + zone labels as HTML markers (no glyph server needed: works offline)
    markers.current.forEach((mk) => mk.remove())
    markers.current = state.valves.map((v) => {
      const d = document.createElement('div')
      d.className = 'pointer-events-none rounded bg-white/90 px-1 text-[10px] font-bold text-ink shadow-sm'
      d.style.transform = 'translateY(16px)'
      const zn = state.zones.find((z) => z.code === v.zone)?.name ?? v.zone
      d.textContent = `${v.code.replace('V_', 'V-')} · ${zn.length > 26 ? zn.slice(0, 25) + '…' : zn}`
      return new maplibregl.Marker({ element: d }).setLngLat([v.lon, v.lat]).addTo(m)
    })
    ;(m.getSource('depot') as GeoJSONSource).setData({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: state.depot.lonlat }, properties: {} }] })
  }, [ready, state, selectedZone])

  // time-dependent: node colours and valve open state
  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    const tl = plan?.timeline
    const t = tl ? tl.times_min[Math.min(timeIdx, tl.times_min.length - 1)] : 0
    const idx = new Map((plan?.node_order ?? []).map((n, i) => [n, i]))
    const ti = tl ? Math.min(timeIdx, tl.pressure_m.length - 1) : 0
    const pmax = Math.max(1, ...(tl?.pressure_m[ti] ?? [1]))
    const [e0, e1] = elevRange
    ;(m.getSource('nodes') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: state.nodes.map((n) => {
        const i = idx.get(n.code)
        const s = tl && i !== undefined ? tl.cum_s[Math.min(timeIdx, tl.cum_s.length - 1)][i] : 0
        const p = tl && i !== undefined ? tl.pressure_m[Math.min(timeIdx, tl.pressure_m.length - 1)][i] : 0
        return { type: 'Feature', geometry: { type: 'Point', coordinates: [n.lon, n.lat] },
          properties: { name: n.street_name, code: n.street_code.toUpperCase(), zone: n.zone, pop: n.population, s_label: pct(s), p: p.toFixed(1), elev: n.elevation.toFixed(1),
            color: colorMode === 'satisfaction' ? bandColor(s) : colorMode === 'pressure' ? (p <= 0.5 ? '#ffffff' : mix(...RAMPS.pressure, p / pmax)) : mix(...RAMPS.elevation, (n.elevation - e0) / Math.max(1, e1 - e0)) } }
      }),
    })
    const wins = new Map((plan?.windows ?? []).map((w) => [w.valve, w]))
    ;(m.getSource('valves') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: state.valves.map((v) => {
        const w = wins.get(v.code)
        const open = !!w && t >= w.open_min && t < w.close_min
        return { type: 'Feature', geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
          properties: { label: v.code.replace('V_', 'V-'), zone: v.zone, open, window: w ? `${fmtMin(w.open_min)}–${fmtMin(w.close_min)} · ${w.turns}/${v.full_turns} turns` : 'not scheduled' } }
      }),
    })
  }, [ready, state, plan, timeIdx, colorMode, elevRange])

  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    ;(m.getSource('reports') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: layers.reports ? reports.map((r, k) => {
        // jitter reports around their street so overlapping reports stay visible
        const a = (k * 2.399) % (2 * Math.PI), rr = 0.00012 + (k % 3) * 0.00005
        return { type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon + Math.cos(a) * rr, r.lat + Math.sin(a) * rr] },
          properties: { cat: r.category, status: r.status, street: r.street_name, reasons: r.reasons.join(', ') } }
      }) : [],
    })
    ;(m.getSource('routes') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: layers.routes ? routes.filter((r) => r.steps.length).map((r, i) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: [state.depot.lonlat, ...r.steps.map((s) => [s.lon, s.lat] as [number, number])] },
        properties: { color: ROUTE_COLORS[i % ROUTE_COLORS.length] },
      })) : [],
    })
    ;(m.getSource('tankers') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: tankers.filter((t) => t.status !== 'rejected').map((t) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [t.lon, t.lat] }, properties: { street: t.drop_street, loads: t.loads, status: t.status } })),
    })
  }, [ready, reports, routes, tankers, layers, state.depot])

  // search / insight focus: fly there and drop a labelled pin
  const pin = useRef<maplibregl.Marker | null>(null)
  useEffect(() => {
    const m = map.current
    if (!m || !ready || !focus) return
    m.flyTo({ center: [focus.lon, focus.lat], zoom: focus.label.startsWith('Zone') ? 16.2 : 17.4, duration: 1100, essential: true })
    pin.current?.remove()
    const d = document.createElement('div')
    d.className = 'pointer-events-none flex flex-col items-center'
    d.innerHTML = `<div class="rounded-md bg-[#0a1f33] px-2 py-1 text-[11px] font-bold text-white shadow-lg">${focus.label.replace(/</g, '&lt;')}</div><div class="h-3 w-0.5 bg-[#0a1f33]"></div><div class="h-3 w-3 animate-ping rounded-full bg-[#5fb0f0]"></div>`
    pin.current = new maplibregl.Marker({ element: d, anchor: 'bottom' }).setLngLat([focus.lon, focus.lat]).addTo(m)
    const t = window.setTimeout(() => { pin.current?.remove(); pin.current = null }, 6000)
    return () => window.clearTimeout(t)
  }, [focus, ready])

  // basemap, 3D terrain and imagery-aware styling
  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    m.setLayoutProperty('osm', 'visibility', basemap === 'streets' ? 'visible' : 'none')
    m.setLayoutProperty('esri', 'visibility', basemap === 'satellite' ? 'visible' : 'none')
    m.setLayoutProperty('s2', 'visibility', basemap === 'sentinel' ? 'visible' : 'none')
    m.setLayoutProperty('hillshade', 'visibility', terrain ? 'visible' : 'none')
    m.setPaintProperty('zones-fill', 'fill-opacity', imagery ? ['case', ['get', 'selected'], 0.28, 0.06] : 0.75)
    m.setPaintProperty('zones-fill', 'fill-color', imagery ? '#ffffff' : ['case', ['get', 'selected'], '#dcecfb', '#eef3f7'])
    m.setPaintProperty('zones-line', 'line-color', imagery ? '#ffffff' : '#b9c8d6')
    m.setPaintProperty('zones-line', 'line-width', imagery ? 1.6 : 1)
    m.setPaintProperty('pipes', 'line-color', imagery
      ? ['case', ['get', 'burst'], '#ff5a4f', ['get', 'trunk'], '#4fd1ff', '#d8ecff']
      : ['case', ['get', 'burst'], '#cf3a32', ['get', 'trunk'], '#5b7489', '#9fb2c3'])
    m.setPaintProperty('routes', 'line-color', imagery ? ['match', ['get', 'color'], ROUTE_COLORS[0], '#e3b8ff', '#7ff5e0'] : ['get', 'color'])
    if (terrain) {
      m.setTerrain({ source: 'dem', exaggeration: 3 })
      m.easeTo({ pitch: 58, bearing: -20, duration: 900 })
    } else {
      m.setTerrain(null)
      m.easeTo({ pitch: 0, bearing: 0, duration: 600 })
    }
  }, [ready, basemap, terrain, imagery])

  return (
    <div className="relative h-full w-full overflow-hidden rounded-xl">
      <div ref={el} className="h-full w-full" />
      {hover && (
        <div className="pointer-events-none absolute z-10 max-w-[240px] rounded-lg border border-line bg-white px-2.5 py-2 text-xs leading-relaxed shadow-md"
          style={{ left: Math.min(hover.x + 12, 9999), top: hover.y + 12 }} dangerouslySetInnerHTML={{ __html: hover.html }} />
      )}
      <div className="absolute bottom-2 left-2 hidden w-[188px] rounded-lg sm:block border border-line bg-white/95 p-2.5 text-[11px] shadow-sm backdrop-blur">
        <div className="mb-1.5 flex rounded-md bg-canvas p-0.5 text-[10px] font-semibold" role="radiogroup" aria-label="Colour streets by">
          {(['satisfaction', 'pressure', 'elevation'] as const).map((c) => (
            <button key={c} role="radio" aria-checked={colorMode === c} onClick={() => setColorMode(c)}
              className={`flex-1 rounded px-1 py-0.5 capitalize ${colorMode === c ? 'bg-white shadow-sm' : 'text-ink-3'}`}>{c === 'satisfaction' ? 'Satisf.' : c}</button>
          ))}
        </div>
        {colorMode === 'satisfaction' && <>
          <div className="label mb-1">Cumulative satisfaction</div>
          {BANDS.map((b) => (
            <div key={b.label} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: b.color }} />{b.label}</div>
          ))}
        </>}
        {colorMode !== 'satisfaction' && <>
          <div className="label mb-1">{colorMode === 'pressure' ? 'Pressure head at scrub time' : 'Ground elevation (SRTM 30 m)'}</div>
          <div className="h-2.5 rounded-full" style={{ background: `linear-gradient(90deg, ${RAMPS[colorMode][0]}, ${RAMPS[colorMode][1]})` }} />
          <div className="num mt-0.5 flex justify-between text-ink-3">
            {colorMode === 'pressure' ? <><span>0 m</span><span>max</span></> : <><span>{elevRange[0].toFixed(0)} m</span><span>{elevRange[1].toFixed(0)} m</span></>}
          </div>
          {colorMode === 'pressure' && <div className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full border border-ink-3 bg-white" />no pressure (dry)</div>}
        </>}
        <div className="mt-1.5 flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full border-2 border-ink bg-water-500" />Valve open <span className="ml-1 h-2.5 w-2.5 rounded-full border-2 border-ink bg-white" />closed</div>
        <div className="flex items-center gap-1.5"><span className="h-[3px] w-4 rounded" style={{ background: imagery ? '#4fd1ff' : '#5b7489' }} />Trunk main <span className="ml-1 h-[2px] w-4 rounded" style={{ background: imagery ? '#d8ecff' : '#9fb2c3', outline: imagery ? '1px solid #8aa' : undefined }} />Street main</div>
        {routes.some((r) => r.steps.length) && layers.routes && routes.map((r, i) => (
          <div key={r.valveman.id} className="flex items-center gap-1.5"><span className="h-0.5 w-4" style={{ background: ROUTE_COLORS[i % 2] }} />Route · {r.valveman.name}</div>
        ))}
      </div>
      <div className="absolute left-2 right-12 top-2 flex flex-col items-end gap-1">
        <div className="flex flex-wrap justify-end gap-1 rounded-lg border border-line bg-white/95 p-1 text-[11px] font-semibold shadow-sm" role="radiogroup" aria-label="Basemap">
          {BASEMAPS.map((b) => (
            <button key={b.id} role="radio" aria-checked={basemap === b.id} onClick={() => setBasemap(b.id)} title={b.title + (!real && b.id !== 'none' ? ' — note: this network\'s coordinates are synthetic, so imagery under it is not the modelled place' : '')}
              className={`rounded-md px-2 py-1 ${basemap === b.id ? 'bg-ink text-white' : 'text-ink-2 hover:bg-canvas'}`}>{b.label}</button>
          ))}
        </div>
        <div className="flex gap-1 rounded-lg border border-line bg-white/95 p-1 text-[11px] font-semibold shadow-sm">
          {(['reports', 'routes'] as const).map((k) => (
            <button key={k} onClick={() => setLayers((l) => ({ ...l, [k]: !l[k] }))}
              className={`rounded-md px-2 py-1 ${layers[k] ? 'bg-ink text-white' : 'text-ink-2 hover:bg-canvas'}`}>{k[0].toUpperCase() + k.slice(1)}</button>
          ))}
          <button onClick={() => setTerrain((t) => !t)} title="Tilted 3D terrain (Mapzen/AWS terrain tiles, 3× vertical exaggeration) with hillshade. Internet required."
            className={`rounded-md px-2 py-1 ${terrain ? 'bg-ink text-white' : 'text-ink-2 hover:bg-canvas'}`}>3D terrain</button>
        </div>
      </div>
    </div>
  )
}
