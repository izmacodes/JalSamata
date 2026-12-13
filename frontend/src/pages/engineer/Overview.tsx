import { motion } from 'framer-motion'
import { AlertTriangle, ArrowRight, CheckCircle2, Droplets, Gauge, Info, Pause, Play, Timer, Truck, Users, Waves } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '../../lib/api'
import { fmtMin, litres, num, pct } from '../../lib/format'
import { ScheduleGantt, ZoneBars } from './charts'
import { useEngineer } from './context'
import { MapView } from './MapView'
import { CalibrationPanel, DisruptionPanel, FieldPanel, PlanPanel, ReportsPanel, TankerPanel } from './panels'
import { TerrainProfile } from './Profile'
import type { ReportsResp, State, TankerT, VmRoute } from './types'

const TABS = ['Plan', 'Reports', 'Calibration', 'Disruption', 'Tankers', 'Field'] as const
type Tab = (typeof TABS)[number]

function Kpi({ label, value, sub, tone = 'ink', title, icon }: { label: string; value: string; sub?: ReactNode; tone?: 'ink' | 'ok' | 'dry' | 'warn'; title?: string; icon: ReactNode }) {
  const color = { ink: 'text-ink', ok: 'text-ok-700', dry: 'text-dry-700', warn: 'text-warn-700' }[tone]
  return (
    <div className="panel relative overflow-hidden px-4 py-3" title={title}>
      <div className="flex items-center justify-between"><div className="label">{label}</div><span className="text-ink-3/70">{icon}</span></div>
      <div className={`num mt-1 text-[26px] font-extrabold leading-none tracking-tight ${color}`}>{value}</div>
      {sub && <div className="num mt-1.5 text-[11px] text-ink-3">{sub}</div>}
    </div>
  )
}

type Insight = { level: 'critical' | 'warn' | 'ok' | 'info'; text: ReactNode; action?: { label: string; run: () => void } }

/**
 * Rule-based insights: deterministic checks over the simulated state (thresholds documented
 * in Data & methods). They are not predictions and not AI-generated text.
 */
function insightsFor(state: State, reports: ReportsResp | null, tankers: TankerT[], go: { tab: (t: Tab) => void; zone: (z: string) => void }): Insight[] {
  const out: Insight[] = []
  const a = state.active?.metrics
  const life = state.assumptions.lifeline_s
  if (!a) return out
  if (state.active?.kind === 'manual') out.push({ level: 'info', text: <>The live plan is still the <b>manual baseline</b>. Optimizing typically takes 10–30 s on this network.</>, action: { label: 'Optimize', run: () => go.tab('Plan') } })
  const zs = Object.entries(a.zone_s).sort((x, y) => x[1] - y[1])
  const below = zs.filter(([, s]) => s < life)
  if (below.length) {
    const [z, s] = below[0]
    const name = state.zones.find((x) => x.code === z)?.name
    out.push({ level: s < 0.3 ? 'critical' : 'warn', text: <><b>{below.length} zone{below.length > 1 ? 's' : ''}</b> below the {pct(life)} lifeline. Worst: zone {z} ({name}) at <b>{pct(s)}</b>.</>, action: { label: 'Inspect zone', run: () => go.zone(z) } })
  } else out.push({ level: 'ok', text: <>All zones meet the {pct(life)} lifeline under the live plan.</> })
  if (a.dry_nodes > 0) out.push({ level: 'warn', text: <><b>{a.dry_nodes}</b> street{a.dry_nodes > 1 ? 's' : ''} receive under 10% of their requirement (simulated).</> })
  const rec = tankers.filter((t) => t.status === 'recommended')
  if (rec.length) out.push({ level: 'warn', text: <><b>{rec.length}</b> tanker recommendation{rec.length > 1 ? 's' : ''} awaiting your decision.</>, action: { label: 'Review', run: () => go.tab('Tankers') } })
  const ev = state.events_summary
  if (ev.cant_do) out.push({ level: 'warn', text: <><b>{ev.cant_do}</b> valve operation{ev.cant_do > 1 ? 's' : ''} reported as “can’t do” by valvemen.</>, action: { label: 'Field', run: () => go.tab('Field') } })
  if (reports && reports.total >= 10) {
    const disc = reports.reports.filter((r) => r.status === 'discounted' || r.status === 'rejected').length / reports.total
    if (disc > 0.3) out.push({ level: 'warn', text: <><b>{pct(disc)}</b> of today’s reports were discounted or rejected. Calibration is unreliable above ~10% unreliable reporters.</>, action: { label: 'Reports', run: () => go.tab('Reports') } })
    else out.push({ level: 'info', text: <><b>{reports.total}</b> resident reports today, {pct(1 - disc)} accepted. Enough to run calibration if 3+ per zone.</>, action: { label: 'Calibrate', run: () => go.tab('Calibration') } })
  }
  if (state.disruptions.length) out.push({ level: 'warn', text: <><b>{state.disruptions.length}</b> active disruption{state.disruptions.length > 1 ? 's' : ''} included in every simulation.</>, action: { label: 'Disruptions', run: () => go.tab('Disruption') } })
  return out
}

export function Overview() {
  const { nid, state, stateError, reloadState, notify, lastEvent, focus, setFocus } = useEngineer()
  const [reports, setReports] = useState<ReportsResp | null>(null)
  const [routes, setRoutes] = useState<VmRoute[]>([])
  const [tankers, setTankers] = useState<{ tasks: TankerT[]; preview: never[] }>({ tasks: [], preview: [] })
  const [tab, setTab] = useState<Tab>('Plan')
  const [view, setView] = useState<'active' | 'manual'>('active')
  const [timeIdx, setTimeIdx] = useState(96)
  const [playing, setPlaying] = useState(false)
  const [zone, setZone] = useState<string | null>(null)
  const timer = useRef<number | null>(null)

  const loadReports = useCallback(() => api<ReportsResp>(`/reports?network_id=${nid}`).then(setReports).catch(() => {}), [nid])
  const loadField = useCallback(() => {
    api<VmRoute[]>(`/valvemen?network_id=${nid}`).then(setRoutes).catch(() => {})
    api<{ tasks: TankerT[]; preview: never[] }>(`/tanker-tasks?network_id=${nid}`).then(setTankers).catch(() => {})
  }, [nid])
  const reloadAll = useCallback(() => { reloadState(); loadReports(); loadField() }, [reloadState, loadReports, loadField])
  useEffect(() => { setReports(null); setRoutes([]); setZone(null); loadReports(); loadField() }, [nid, loadReports, loadField])
  useEffect(() => {
    if (!lastEvent) return
    if (lastEvent.type === 'report') loadReports()
    else { loadField(); loadReports() }
  }, [lastEvent, loadReports, loadField])
  useEffect(() => { if (focus?.zone) setZone(focus.zone) }, [focus])

  const plan = state ? (view === 'active' ? state.active : state.manual) : null
  const times = plan?.timeline.times_min ?? []
  useEffect(() => {
    if (!playing) return
    timer.current = window.setInterval(() => setTimeIdx((i) => (i + 1 >= times.length ? 0 : i + 1)), 160)
    return () => { if (timer.current) window.clearInterval(timer.current) }
  }, [playing, times.length])

  const insights = useMemo(() => state ? insightsFor(state, reports, tankers.tasks, {
    tab: (t) => { setTab(t); document.getElementById('actions')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) },
    zone: (z) => {
      const ns = state.nodes.filter((n) => n.zone === z)
      setZone(z)
      setFocus({ lon: ns.reduce((s, n) => s + n.lon, 0) / ns.length, lat: ns.reduce((s, n) => s + n.lat, 0) / ns.length, zone: z, label: `Zone ${z}` })
    },
  }) : [], [state, reports, tankers.tasks, setFocus])

  if (!state) return <div className="flex h-[60vh] items-center justify-center text-ink-2">{stateError ?? <span className="flex items-center gap-2"><Waves className="animate-pulse text-water-500" size={18} />Loading network…</span>}</div>

  const a = state.active?.metrics, m0 = state.manual?.metrics
  const scrubMin = times[Math.min(timeIdx, times.length - 1)] ?? 0
  const ev = state.events_summary
  const icon = { critical: <AlertTriangle size={15} className="text-dry-500" />, warn: <AlertTriangle size={15} className="text-warn-500" />, ok: <CheckCircle2 size={15} className="text-ok-500" />, info: <Info size={15} className="text-water-500" /> }

  return (
    <div className="space-y-4 p-4 lg:p-6">
      <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" aria-label="Performance metrics (simulated)">
        <Kpi icon={<Users size={16} />} label="Weighted Jain J_w" value={num(a?.jain_w)} sub={<>manual {num(m0?.jain_w)}</>} title="Population-weighted Jain fairness index (1 = perfectly equal)" />
        <Kpi icon={<Droplets size={16} />} label="Mean satisfaction" value={pct(a?.mean_s, 1)} sub={<>manual {pct(m0?.mean_s, 1)}</>} />
        <Kpi icon={<Gauge size={16} />} label="Min zone satisfaction" value={pct(a?.min_zone_s, 1)} tone={(a?.min_zone_s ?? 0) < state.assumptions.lifeline_s ? 'warn' : 'ok'} sub={<>manual {pct(m0?.min_zone_s, 1)} · lifeline {pct(state.assumptions.lifeline_s)}</>} />
        <Kpi icon={<AlertTriangle size={16} />} label="Dry streets" value={String(a?.dry_nodes ?? '—')} tone={(a?.dry_nodes ?? 0) > 0 ? 'dry' : 'ok'} sub={<>manual {m0?.dry_nodes ?? '—'} · of {a?.nodes} streets</>} />
        <Kpi icon={<Timer size={16} />} label="Valve events on time" value={`${ev.on_time}/${ev.total}`} sub={<>{ev.done} done · {ev.cant_do} can’t do</>} tone={ev.cant_do ? 'warn' : 'ink'} />
        <Kpi icon={<Truck size={16} />} label="Water deficit" value={litres(a?.deficit_l)} sub={<>of {litres(a?.required_l)} required · simulated</>} />
      </section>

      <section className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-4">
          <div className="panel p-2">
            <div className="flex flex-wrap items-center gap-2 px-1 pb-2">
              <div className="flex rounded-lg bg-canvas p-0.5 text-xs font-semibold" role="radiogroup" aria-label="Plan shown">
                {(['active', 'manual'] as const).map((v) => (
                  <button key={v} role="radio" aria-checked={view === v} onClick={() => setView(v)} className={`rounded-md px-2.5 py-1 ${view === v ? 'bg-white shadow-sm' : 'text-ink-2'}`}>{v === 'active' ? 'Live plan' : 'Manual baseline'}</button>
                ))}
              </div>
              <button onClick={() => setPlaying((p) => !p)} className="btn-ghost px-2 py-1 text-xs" aria-label={playing ? 'Pause' : 'Play day'}>{playing ? <><Pause size={13} />Pause</> : <><Play size={13} />Play day</>}</button>
              <input aria-label="Time of day" type="range" min={0} max={Math.max(0, times.length - 1)} value={timeIdx} onChange={(e) => { setPlaying(false); setTimeIdx(Number(e.target.value)) }} className="min-w-[160px] flex-1 accent-[#1f6fc5]" />
              <span className="num w-12 text-sm font-extrabold">{fmtMin(scrubMin)}</span>
              <span className="text-[11px] text-ink-3">supply {fmtMin(state.source.window_min[0])}–{fmtMin(state.source.window_min[1])}</span>
            </div>
            <div className="h-[420px] sm:h-[480px]">
              <MapView key={state.network.id} state={state} plan={plan} timeIdx={timeIdx} reports={reports?.reports ?? []} routes={routes} tankers={tankers.tasks} selectedZone={zone} onSelectZone={setZone} focus={focus} />
            </div>
          </div>

          <div className="panel p-4">
            <div className="mb-2 flex items-center justify-between"><h2 className="text-sm font-bold">Valve schedule — manual vs live plan</h2><span className="text-[11px] text-ink-3">hover bars for details</span></div>
            <ScheduleGantt state={state} manual={state.manual} plan={state.active} nowMin={state.now_min} scrubMin={scrubMin} events={state.events} />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
            <div className="panel p-4">
              <h2 className="text-sm font-bold">Zone satisfaction</h2>
              <ZoneBars manual={state.manual} plan={state.active} lifeline={state.assumptions.lifeline_s} />
              <p className="text-[11px] leading-snug text-ink-3">End-of-day S = min(1, delivered/required), EPANET 2.2 pressure-dependent demand, calibrated multipliers{state.disruptions.length ? `, ${state.disruptions.length} active disruption(s)` : ''}.</p>
            </div>
            <div className="panel min-w-0 p-4">
              <TerrainProfile key={state.network.id} state={state} scrubMin={scrubMin} zone={zone} />
            </div>
          </div>
        </div>

        <div className="min-w-0 space-y-4">
          <div className="panel p-4" aria-label="Insights">
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="text-sm font-bold">Insights</h2>
              <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-3" title="Deterministic threshold checks on the simulated state; not predictions">rule-based</span>
            </div>
            <ul className="space-y-1.5">
              {insights.map((i, k) => (
                <motion.li key={k} initial={{ opacity: 0, x: 6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: k * 0.04 }}
                  className="flex items-start gap-2 rounded-lg bg-canvas/70 px-2.5 py-2 text-[12.5px] leading-snug text-ink-2">
                  <span className="mt-0.5 shrink-0">{icon[i.level]}</span>
                  <span className="flex-1">{i.text}</span>
                  {i.action && <button onClick={i.action.run} className="flex shrink-0 items-center gap-0.5 text-[11px] font-bold text-water-700 hover:underline">{i.action.label}<ArrowRight size={11} /></button>}
                </motion.li>
              ))}
            </ul>
          </div>

          <aside id="actions" className="panel flex min-h-[560px] scroll-mt-20 flex-col">
            <nav className="flex overflow-x-auto border-b border-line px-1" role="tablist">
              {TABS.map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                  className={`relative shrink-0 px-2.5 py-2.5 text-xs font-semibold ${tab === t ? 'text-ink' : 'text-ink-3 hover:text-ink-2'}`}>
                  {t}
                  {t === 'Reports' && reports?.total ? <span className="num ml-1 rounded-full bg-water-100 px-1.5 text-[10px] text-water-700">{reports.total}</span> : null}
                  {t === 'Tankers' && tankers.tasks.some((x) => x.status === 'recommended') ? <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-warn-500 align-middle" /> : null}
                  {tab === t && <motion.span layoutId="tab" className="absolute inset-x-1 bottom-0 h-0.5 rounded bg-water-500" />}
                </button>
              ))}
            </nav>
            <div className="flex-1 overflow-auto p-4">
              {tab === 'Plan' && <PlanPanel state={state} reload={reloadAll} notify={notify} />}
              {tab === 'Reports' && <ReportsPanel state={state} reports={reports} reload={reloadAll} notify={notify} />}
              {tab === 'Calibration' && <CalibrationPanel state={state} reload={reloadAll} notify={notify} />}
              {tab === 'Disruption' && <DisruptionPanel state={state} reload={reloadAll} notify={notify} />}
              {tab === 'Tankers' && <TankerPanel tankers={tankers.tasks} preview={tankers.preview} reload={reloadAll} notify={notify} />}
              {tab === 'Field' && <FieldPanel routes={routes} state={state} reload={reloadAll} notify={notify} />}
            </div>
          </aside>
        </div>
      </section>

      <footer className="pb-2 text-center text-[11px] text-ink-3">
        JalSamata is a decision-support tool. It does not operate valves or dispatch tankers. All results are hydraulic simulation estimates{state.network.synthetic ? ' on a synthetic network' : state.network.data_class === 'real-geometry-inferred-network' ? ' on an inferred pipe network over real streets and terrain' : ''}, not field measurements.
      </footer>
    </div>
  )
}
