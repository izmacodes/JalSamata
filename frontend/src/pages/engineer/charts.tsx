import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { fmtMin, pct, turnsLabel } from '../../lib/format'
import type { EventT, SimBlock, State, Window } from './types'

const MANUAL = '#b5651d'
const PLAN = '#1f6fc5'
const AXIS = { fontSize: 11, fill: '#6b7f92' }

/** Side-by-side schedule comparison: per zone valve, manual (thin, ochre) vs plan (blue) windows. */
export function ScheduleGantt({ state, manual, plan, nowMin, scrubMin, events }: {
  state: State; manual: SimBlock | null; plan: SimBlock | null; nowMin: number; scrubMin: number; events: EventT[]
}) {
  const [hover, setHover] = useState<{ x: number; y: number; text: string } | null>(null)
  const [w0, w1] = state.source.window_min
  const t0 = w0 - 30, t1 = w1 + 30
  const W = 760, left = 150, right = 12, rowH = 30, top = 22
  const x = (m: number) => left + ((m - t0) / (t1 - t0)) * (W - left - right)
  const rows = state.zones.map((z) => z)
  const H = top + rows.length * rowH + 8
  const mw = new Map((manual?.windows ?? []).map((w) => [w.valve, w]))
  const pw = new Map((plan?.windows ?? []).map((w) => [w.valve, w]))
  const evByKey = new Map(events.map((e) => [e.key, e]))
  const ticks: number[] = []
  for (let m = Math.ceil(t0 / 60) * 60; m <= t1; m += 60) ticks.push(m)

  const bar = (w: Window | undefined, y: number, h: number, color: string, label: string, full: number) => {
    if (!w) return null
    const frac = w.turns / full
    return (
      <g onMouseMove={(e) => setHover({ x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY, text: `${label}: ${fmtMin(w.open_min)}–${fmtMin(w.close_min)} · ${turnsLabel(w.turns)}/${full} turns (${pct(frac)})` })}
        onMouseLeave={() => setHover(null)}>
        <rect x={x(w.open_min)} y={y} width={Math.max(2, x(w.close_min) - x(w.open_min))} height={h} rx={4} fill={color} opacity={0.25 + 0.75 * frac} />
        <rect x={x(w.open_min) - 2} y={y - 4} width={x(w.close_min) - x(w.open_min) + 4} height={h + 8} fill="transparent" />
      </g>
    )
  }

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Valve schedule comparison: manual baseline versus JalSamata plan">
        <rect x={x(w0)} y={top - 6} width={x(w1) - x(w0)} height={H - top} fill="#eef6fe" />
        {ticks.map((m) => (
          <g key={m}>
            <line x1={x(m)} x2={x(m)} y1={top - 6} y2={H - 4} stroke="#e3e9ef" />
            <text x={x(m)} y={12} textAnchor="middle" style={AXIS}>{fmtMin(m)}</text>
          </g>
        ))}
        {rows.map((z, i) => {
          const y = top + i * rowH
          const v = state.valves.find((vv) => vv.code === z.valve)!
          const eo = evByKey.get(`${z.valve}:open`), ec = evByKey.get(`${z.valve}:close`)
          return (
            <g key={z.code}>
              <text x={8} y={y + 13} style={{ fontSize: 12, fontWeight: 600, fill: '#0f2a43' }}><title>{z.name}</title>{z.code} · {z.name.length > 17 ? z.name.slice(0, 16) + '…' : z.name}</text>
              <text x={8} y={y + 25} style={{ fontSize: 10, fill: '#6b7f92' }}>{z.valve.replace('V_', 'V-')} · ×{z.multiplier.toFixed(2)} demand</text>
              {bar(mw.get(z.valve), y + 3, 5, MANUAL, 'Manual', v.full_turns)}
              {bar(pw.get(z.valve), y + 11, 13, PLAN, 'Plan', v.full_turns)}
              {[eo, ec].map((e) => e && e.status !== 'pending' && (
                <g key={e.key}>
                  <circle cx={x(e.target_min)} cy={y + 17.5} r={4.5} fill={e.status === 'done' ? '#23935e' : '#cf3a32'} stroke="#fff" strokeWidth={1.5} />
                </g>
              ))}
            </g>
          )
        })}
        <line x1={x(scrubMin)} x2={x(scrubMin)} y1={top - 8} y2={H - 4} stroke="#0f2a43" strokeWidth={1} strokeDasharray="3 3" />
        {nowMin >= t0 && nowMin <= t1 && (
          <g>
            <line x1={x(nowMin)} x2={x(nowMin)} y1={top - 8} y2={H - 4} stroke="#c98112" strokeWidth={2} />
            <text x={x(nowMin) + 3} y={top - 9} style={{ fontSize: 10, fontWeight: 700, fill: '#8a5600' }}>now</text>
          </g>
        )}
      </svg>
      {hover && <div className="pointer-events-none absolute rounded-md border border-line bg-white px-2 py-1 text-xs shadow" style={{ left: hover.x + 10, top: hover.y + 10 }}>{hover.text}</div>}
      <div className="mt-1 flex flex-wrap items-center gap-4 text-[11px] text-ink-2">
        <span className="flex items-center gap-1.5"><span className="h-1.5 w-5 rounded" style={{ background: MANUAL }} />Manual baseline</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-5 rounded" style={{ background: PLAN }} />Live plan (opacity = valve opening)</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-5 rounded bg-water-50 ring-1 ring-line" />Source window</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-ok-500" />Done <span className="ml-1 h-2.5 w-2.5 rounded-full bg-dry-500" />Can’t do</span>
      </div>
    </div>
  )
}

export function ZoneBars({ manual, plan, lifeline }: { manual: SimBlock | null; plan: SimBlock | null; lifeline: number }) {
  const zones = Object.keys(plan?.metrics.zone_s ?? manual?.metrics.zone_s ?? {})
  const data = zones.map((z) => ({ zone: z, Manual: manual?.metrics.zone_s[z] ?? null, Plan: plan?.metrics.zone_s[z] ?? null }))
  return (
    <ResponsiveContainer width="100%" height={190}>
      <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -18 }} barGap={2} barCategoryGap="22%">
        <CartesianGrid vertical={false} stroke="#eef2f6" />
        <XAxis dataKey="zone" tick={AXIS} axisLine={false} tickLine={false} />
        <YAxis domain={[0, 1]} tickFormatter={(v) => `${Math.round(v * 100)}%`} tick={AXIS} axisLine={false} tickLine={false} />
        <Tooltip formatter={(v) => pct(Number(v), 1)} cursor={{ fill: '#f4f7fa' }} />
        <Legend iconType="square" iconSize={9} wrapperStyle={{ fontSize: 11 }} />
        <ReferenceLine y={lifeline} stroke="#8a5600" strokeDasharray="4 3" label={{ value: 'lifeline', position: 'insideTopRight', fontSize: 10, fill: '#8a5600' }} />
        <Bar dataKey="Manual" fill={MANUAL} radius={[4, 4, 0, 0]} isAnimationActive={false} />
        <Bar dataKey="Plan" fill={PLAN} radius={[4, 4, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  )
}

export function OptProgress({ history }: { history: { sims: number; objective: number; jain_w: number; min_s: number }[] }) {
  if (!history.length) return null
  return (
    <ResponsiveContainer width="100%" height={120}>
      <LineChart data={history} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke="#eef2f6" />
        <XAxis dataKey="sims" tick={AXIS} axisLine={false} tickLine={false} />
        <YAxis tick={AXIS} axisLine={false} tickLine={false} width={44} tickFormatter={(v) => Number(v).toFixed(2)} domain={['auto', 'auto']} />
        <Tooltip formatter={(v) => Number(v).toFixed(3)} labelFormatter={(l) => `after ${l} simulations`} />
        <Line type="stepAfter" dataKey="objective" name="Objective F(x)" stroke={PLAN} strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  )
}
