import { useEffect, useMemo, useState } from 'react'
import { Area, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api } from '../../lib/api'
import { fmtMin, pct } from '../../lib/format'
import type { State } from './types'

type Pt = { id: string; dist_m: number; ground_m: number; zone: string | null; via: string | null; pressure_m: number[] }
type ProfileResp = { node: string; plan: string; times_min: number[]; required_pressure_m: number; path: Pt[]; source_head_m: number | null }

const MANUAL = '#b5651d'
const PLAN = '#1f6fc5'
const GROUND = '#9a8166'
const AXIS = { fontSize: 11, fill: '#6b7f92' }

/**
 * Longitudinal section from the source to a chosen street: ground (SRTM / model elevation) and the
 * simulated hydraulic grade line (ground + pressure head) for the manual baseline and the live plan,
 * at the console's scrub time. One axis: everything is metres above sea level.
 */
export function TerrainProfile({ state, scrubMin, zone }: { state: State; scrubMin: number; zone: string | null }) {
  const worstZone = useMemo(() => {
    const zs = state.manual?.metrics.zone_s ?? {}
    return Object.keys(zs).sort((a, b) => zs[a] - zs[b])[0] ?? state.zones[0]?.code
  }, [state.manual, state.zones])
  const [z, setZ] = useState<string>(zone ?? worstZone)
  useEffect(() => { if (zone) setZ(zone) }, [zone])
  const zoneNodes = useMemo(() => state.nodes.filter((n) => n.zone === z), [state.nodes, z])
  // default target: the street in the zone with the lowest satisfaction under the live plan
  const defaultNode = useMemo(() => {
    const ns = state.active?.node_s ?? state.manual?.node_s ?? {}
    return [...zoneNodes].sort((a, b) => (ns[a.code] ?? 1) - (ns[b.code] ?? 1) || b.elevation - a.elevation)[0]?.code
  }, [zoneNodes, state.active, state.manual])
  const [node, setNode] = useState<string | undefined>(defaultNode)
  useEffect(() => setNode(defaultNode), [defaultNode])
  const [data, setData] = useState<{ manual: ProfileResp; active: ProfileResp } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const ver = `${state.active?.schedule_id}-${state.disruptions.length}-${state.zones.map((x) => x.multiplier).join(',')}`

  useEffect(() => {
    if (!node) return
    let alive = true
    Promise.all((['manual', 'active'] as const).map((p) => api<ProfileResp>(`/networks/${state.network.id}/profile?node=${node}&plan=${p}`)))
      .then(([manual, active]) => { if (alive) { setData({ manual, active }); setErr(null) } })
      .catch((e) => alive && setErr((e as Error).message))
    return () => { alive = false }
  }, [node, state.network.id, ver])

  // outside the supply window the mains drain and EPANET heads are not meaningful: show mid-window
  const [w0, w1] = state.source.window_min
  const inWindow = scrubMin >= w0 && scrubMin < w1
  const tShow = inWindow ? scrubMin : w0 + Math.round((w1 - w0) / 2)
  const ti = data ? Math.max(0, data.active.times_min.findIndex((t) => t >= tShow)) : 0
  const floor = (g: number, h: number) => Math.max(h, g - 3) // below-ground grade clipped at 3 m under ground
  const rows = data?.active.path.map((p, k) => {
    const m = data.manual.path[k]
    const hp = floor(p.ground_m, p.ground_m + p.pressure_m[ti])
    const hm = m ? floor(m.ground_m, m.ground_m + m.pressure_m[Math.min(ti, m.pressure_m.length - 1)]) : null
    return { d: Math.round(p.dist_m), id: p.id, ground: p.ground_m, plan: +hp.toFixed(2), manual: hm === null ? null : +hm.toFixed(2),
      service: +(p.ground_m + data.active.required_pressure_m).toFixed(2), zone: p.zone }
  }) ?? []
  const lo = Math.floor(Math.min(...rows.map((r) => Math.min(r.ground, r.plan, r.manual ?? Infinity))) - 3)
  const hi = Math.ceil(Math.max(...rows.map((r) => Math.max(r.service, r.plan, r.manual ?? -Infinity))) + 3)
  const target = state.nodes.find((n) => n.code === node)
  const sPlan = target ? state.active?.node_s[target.code] : undefined
  const sMan = target ? state.manual?.node_s[target.code] : undefined

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-bold">Terrain & hydraulic grade — source to street</h2>
        <span className="text-[11px] text-ink-3">{inWindow ? <>at {fmtMin(tShow)} · scrub the map timeline to animate</> : <>showing {fmtMin(tShow)}: source is off at {fmtMin(scrubMin)}, scrub into {fmtMin(w0)}–{fmtMin(w1)}</>}</span>
        <div className="ml-auto flex items-center gap-1.5 text-xs">
          <select aria-label="Zone" value={z} onChange={(e) => setZ(e.target.value)} className="rounded-md border border-line bg-white px-1.5 py-1">
            {state.zones.map((x) => <option key={x.code} value={x.code}>Zone {x.code}</option>)}
          </select>
          <select aria-label="Street" value={node} onChange={(e) => setNode(e.target.value)} className="max-w-[220px] rounded-md border border-line bg-white px-1.5 py-1">
            {zoneNodes.map((n) => <option key={n.code} value={n.code}>{n.street_code.toUpperCase()} · {n.street_name}</option>)}
          </select>
        </div>
      </div>
      {err && <p className="text-xs text-dry-700">{err}</p>}
      <ResponsiveContainer width="100%" height={210}>
        <ComposedChart data={rows} margin={{ top: 6, right: 10, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="#eef2f6" />
          <XAxis dataKey="d" type="number" domain={[0, 'dataMax']} tick={AXIS} axisLine={false} tickLine={false} tickFormatter={(v) => `${v} m`} />
          <YAxis domain={[lo, hi]} tick={AXIS} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => `${v} m`} allowDataOverflow />
          <Tooltip labelFormatter={(d, p) => `${p?.[0]?.payload?.id ?? ''} · ${d} m from source`} formatter={(v, n) => [`${Number(v).toFixed(1)} m`, n]} />
          <Legend iconSize={9} wrapperStyle={{ fontSize: 11 }} />
          <Area type="linear" dataKey="ground" name="Ground (SRTM)" stroke={GROUND} strokeWidth={1.5} fill="#efe6da" fillOpacity={0.9} baseValue={lo} isAnimationActive={false} />
          <Line type="linear" dataKey="service" name="Ground + 10 m (full service)" stroke="#6b7f92" strokeDasharray="4 3" strokeWidth={1} dot={false} isAnimationActive={false} />
          <Line type="linear" dataKey="manual" name="Grade line · manual" stroke={MANUAL} strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line type="linear" dataKey="plan" name="Grade line · live plan" stroke={PLAN} strokeWidth={2} dot={{ r: 2.5 }} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
      <p className="text-[11px] leading-snug text-ink-3">
        {target && <>Target <b className="text-ink-2">{target.street_name}</b> ({target.street_code.toUpperCase()}, {target.elevation.toFixed(0)} m): end-of-day satisfaction {pct(sMan)} manual → <b className="text-ink-2">{pct(sPlan)}</b> live plan. </>}
        Where the grade line falls below the ground the main is not running full and streets there get no water; where it is below the dashed line, delivery is reduced (pressure-dependent demand). Below-ground grade is drawn at most 3 m under the ground. The step at 0 m is the source flow-control valve.
      </p>
    </div>
  )
}
