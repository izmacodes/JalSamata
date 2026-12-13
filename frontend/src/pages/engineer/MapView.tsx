import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MLMap, MapLayerMouseEvent } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
// MapLibre resolves its worker relative to its own module; bundling breaks that,
// so ship the self-contained worker as an asset and point MapLibre at it.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useEffect, useMemo, useRef, useState } from 'react'
import { BANDS, bandColor, fmtMin, pct } from '../../lib/format'
import type { ReportT, SimBlock, State, TankerT, VmRoute } from './types'

maplibregl.setWorkerUrl(workerUrl)

const ROUTE_COLORS = ['#7a3fb0', '#0f8a8a'] // route lines (identity) — distinct from status bands

type Props = {
  state: State
  plan: SimBlock | null
  timeIdx: number
  reports: ReportT[]
  routes: VmRoute[]
  tankers: TankerT[]
  selectedZone: string | null
  onSelectZone: (z: string | null) => void
}

export function MapView({ state, plan, timeIdx, reports, routes, tankers, selectedZone, onSelectZone }: Props) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MLMap | null>(null)
  const markers = useRef<maplibregl.Marker[]>([])
  const [ready, setReady] = useState(false)
  const [layers, setLayers] = useState({ reports: true, routes: true, basemap: false })
  const [hover, setHover] = useState<{ x: number; y: number; html: string } | null>(null)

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
          osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, attribution: '© OpenStreetMap contributors' },
        },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': '#f6f9fb' } },
          { id: 'osm', type: 'raster', source: 'osm', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.45, 'raster-saturation': -0.8 } },
        ],
      },
      bounds,
      fitBoundsOptions: { padding: { top: 60, bottom: 30, left: 210, right: 60 } },
      attributionControl: { compact: true },
    })
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    m.on('load', () => {
      const empty = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection
      for (const id of ['zones', 'pipes', 'nodes', 'valves', 'reports', 'routes', 'tankers', 'depot']) m.addSource(id, { type: 'geojson', data: empty })
      m.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': ['case', ['get', 'selected'], '#dcecfb', '#eef3f7'], 'fill-opacity': 0.75 } })
      m.addLayer({ id: 'zones-line', type: 'line', source: 'zones', paint: { 'line-color': '#b9c8d6', 'line-width': 1, 'line-dasharray': [3, 2] } })
      m.addLayer({ id: 'pipes', type: 'line', source: 'pipes', layout: { 'line-cap': 'round' }, paint: {
        'line-color': ['case', ['get', 'burst'], '#cf3a32', ['get', 'trunk'], '#5b7489', '#9fb2c3'],
        'line-width': ['interpolate', ['linear'], ['get', 'd'], 80, 1.5, 150, 3, 350, 6],
      } })
      m.addLayer({ id: 'routes', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 2.5, 'line-dasharray': [2, 1.5], 'line-opacity': 0.85 } })
      m.addLayer({ id: 'nodes', type: 'circle', source: 'nodes', paint: {
        'circle-color': ['get', 'color'], 'circle-radius': ['interpolate', ['linear'], ['get', 'pop'], 150, 6, 400, 10],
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
    tip('nodes', (p) => `<b>${p.name}</b><br/>Zone ${p.zone} · pop ${p.pop}<br/>Satisfaction <b>${p.s_label}</b><br/>Pressure ${p.p} m · elev ${p.elev} m`)
    tip('valves', (p) => `<b>${p.label}</b> · zone ${p.zone}<br/>${p.window}<br/>${p.open ? 'OPEN' : 'closed'} at this time`)
    tip('reports', (p) => `<b>${String(p.cat).replace('_', ' ')}</b> · ${p.status}<br/>${p.street}${p.reasons ? `<br/><i>${p.reasons}</i>` : ''}`)
    tip('tankers', (p) => `<b>Tanker drop (estimate)</b><br/>${p.street}<br/>${p.loads} loads · ${p.status}`)
    tip('pipes', (p) => `<b>${p.id}</b> · ${p.d} mm${p.burst ? '<br/><b style="color:#cf3a32">isolated (burst)</b>' : ''}`)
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
        properties: { id: p.id, d: p.diameter_mm, trunk: p.id.startsWith('PT_') || p.id === 'P_ESR', burst: bursts.has(p.id) },
      })),
    })
    // zone hulls: padded bounding boxes of member nodes
    const zf = state.zones.map((z) => {
      const ns = state.nodes.filter((n) => n.zone === z.code)
      const xs = ns.map((n) => n.lon), ys = ns.map((n) => n.lat)
      const px = 0.0007, py = 0.0006
      const [x0, x1, y0, y1] = [Math.min(...xs) - px, Math.max(...xs) + px, Math.min(...ys) - py, Math.max(...ys) + py]
      return { type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] }, properties: { code: z.code, selected: z.code === selectedZone } }
    })
    ;(m.getSource('zones') as GeoJSONSource).setData({ type: 'FeatureCollection', features: zf })
    // valve + zone labels as HTML markers (no glyph server needed: works offline)
    markers.current.forEach((mk) => mk.remove())
    markers.current = state.valves.map((v) => {
      const d = document.createElement('div')
      d.className = 'pointer-events-none rounded bg-white/90 px-1 text-[10px] font-bold text-ink shadow-sm'
      d.style.transform = 'translateY(16px)'
      d.textContent = `${v.code.replace('V_', 'V-')} · ${state.zones.find((z) => z.code === v.zone)?.name ?? v.zone}`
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
    ;(m.getSource('nodes') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: state.nodes.map((n) => {
        const i = idx.get(n.code)
        const s = tl && i !== undefined ? tl.cum_s[Math.min(timeIdx, tl.cum_s.length - 1)][i] : 0
        const p = tl && i !== undefined ? tl.pressure_m[Math.min(timeIdx, tl.pressure_m.length - 1)][i] : 0
        return { type: 'Feature', geometry: { type: 'Point', coordinates: [n.lon, n.lat] },
          properties: { name: n.street_name, zone: n.zone, pop: n.population, color: bandColor(s), s_label: pct(s), p: p.toFixed(1), elev: n.elevation.toFixed(1) } }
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
  }, [ready, state, plan, timeIdx])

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
    m.setLayoutProperty('osm', 'visibility', layers.basemap ? 'visible' : 'none')
  }, [ready, reports, routes, tankers, layers, state.depot])

  return (
    <div className="relative h-full w-full overflow-hidden rounded-xl">
      <div ref={el} className="h-full w-full" />
      {hover && (
        <div className="pointer-events-none absolute z-10 max-w-[240px] rounded-lg border border-line bg-white px-2.5 py-2 text-xs leading-relaxed shadow-md"
          style={{ left: Math.min(hover.x + 12, 9999), top: hover.y + 12 }} dangerouslySetInnerHTML={{ __html: hover.html }} />
      )}
      <div className="absolute bottom-2 left-2 rounded-lg border border-line bg-white/95 p-2.5 text-[11px] shadow-sm">
        <div className="label mb-1">Cumulative satisfaction</div>
        {BANDS.map((b) => (
          <div key={b.label} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: b.color }} />{b.label}</div>
        ))}
        <div className="mt-1.5 flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full border-2 border-ink bg-water-500" />Valve open <span className="ml-1 h-2.5 w-2.5 rounded-full border-2 border-ink bg-white" />closed</div>
        {routes.some((r) => r.steps.length) && layers.routes && routes.map((r, i) => (
          <div key={r.valveman.id} className="flex items-center gap-1.5"><span className="h-0.5 w-4" style={{ background: ROUTE_COLORS[i % 2] }} />Route · {r.valveman.name}</div>
        ))}
      </div>
      <div className="absolute right-12 top-2 flex gap-1 rounded-lg border border-line bg-white/95 p-1 text-[11px] font-semibold shadow-sm">
        {(['reports', 'routes', 'basemap'] as const).map((k) => (
          <button key={k} onClick={() => setLayers((l) => ({ ...l, [k]: !l[k] }))}
            className={`rounded-md px-2 py-1 ${layers[k] ? 'bg-ink text-white' : 'text-ink-2 hover:bg-canvas'}`}
            title={k === 'basemap' ? 'Loads OpenStreetMap tiles (requires internet). Network coordinates are synthetic.' : undefined}>
            {k === 'basemap' ? 'Street map' : k[0].toUpperCase() + k.slice(1)}
          </button>
        ))}
      </div>
    </div>
  )
}
