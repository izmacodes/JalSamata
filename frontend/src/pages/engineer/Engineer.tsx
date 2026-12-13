import { AnimatePresence, motion } from 'framer-motion'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Brand, SyntheticBadge } from '../../components/Brand'
import { Login } from '../../components/Login'
import { api, getSession, setSession, wsUrl } from '../../lib/api'
import { fmtMin, litres, num, pct } from '../../lib/format'
import { ScheduleGantt, ZoneBars } from './charts'
import { MapView } from './MapView'
import { CalibrationPanel, DisruptionPanel, FieldPanel, PlanPanel, ReportsPanel, TankerPanel } from './panels'
import type { ReportsResp, State, TankerT, VmRoute } from './types'

type Toast = { id: number; msg: string; kind: 'ok' | 'err' }
const TABS = ['Plan', 'Reports', 'Calibration', 'Disruption', 'Tankers', 'Field'] as const
type Tab = (typeof TABS)[number]

export default function Engineer() {
  const [authed, setAuthed] = useState(getSession()?.role === 'engineer')
  if (!authed) return <Login role="engineer" hint="Demo credentials: engineer / jalsamata-demo" onDone={() => setAuthed(true)} />
  return <Console onLogout={() => { setSession(null); setAuthed(false) }} />
}

function Kpi({ label, value, sub, tone = 'ink', title }: { label: string; value: string; sub?: ReactNode; tone?: 'ink' | 'ok' | 'dry' | 'warn'; title?: string }) {
  const color = { ink: 'text-ink', ok: 'text-ok-700', dry: 'text-dry-700', warn: 'text-warn-700' }[tone]
  return (
    <div className="panel px-3.5 py-2.5" title={title}>
      <div className="label">{label}</div>
      <div className={`num mt-0.5 text-2xl font-bold tracking-tight ${color}`}>{value}</div>
      {sub && <div className="num text-[11px] text-ink-3">{sub}</div>}
    </div>
  )
}

function Console({ onLogout }: { onLogout: () => void }) {
  const [state, setState] = useState<State | null>(null)
  const [reports, setReports] = useState<ReportsResp | null>(null)
  const [routes, setRoutes] = useState<VmRoute[]>([])
  const [tankers, setTankers] = useState<{ tasks: TankerT[]; preview: never[] }>({ tasks: [], preview: [] })
  const [tab, setTab] = useState<Tab>('Plan')
  const [view, setView] = useState<'active' | 'manual'>('active')
  const [timeIdx, setTimeIdx] = useState(96)
  const [playing, setPlaying] = useState(false)
  const [zone, setZone] = useState<string | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [live, setLive] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<number | null>(null)

  const notify = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, msg, kind }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000)
  }, [])

  const nid = state?.network.id ?? 1
  const loadState = useCallback(async () => {
    try { setState(await api<State>(`/networks/${nid}/state`)); setError(null) }
    catch (e) { setError((e as Error).message); if (!getSession()) onLogout() }
  }, [nid, onLogout])
  const loadReports = useCallback(() => api<ReportsResp>(`/reports?network_id=${nid}`).then(setReports).catch(() => {}), [nid])
  const loadField = useCallback(() => {
    api<VmRoute[]>(`/valvemen?network_id=${nid}`).then(setRoutes).catch(() => {})
    api<{ tasks: TankerT[]; preview: never[] }>(`/tanker-tasks?network_id=${nid}`).then(setTankers).catch(() => {})
  }, [nid])
  const reloadAll = useCallback(() => { loadState(); loadReports(); loadField() }, [loadState, loadReports, loadField])

  useEffect(() => { reloadAll() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // live console channel: reports appear within ~1 s of submission
  useEffect(() => {
    let ws: WebSocket | null = null
    let retry: number | undefined
    let debounce: number | undefined
    const connect = () => {
      ws = new WebSocket(wsUrl('/ws/console'))
      ws.onopen = () => setLive(true)
      ws.onclose = () => { setLive(false); retry = window.setTimeout(connect, 3000) }
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data)
        if (m.type === 'ping' || m.type === 'job_progress') return
        if (m.type === 'report') {
          loadReports()
          notify(`New report · ${m.street_code.toUpperCase()} · ${String(m.category).replace('_', ' ')} (${m.channel})`)
        }
        window.clearTimeout(debounce)
        debounce = window.setTimeout(() => { loadState(); loadField(); if (m.type !== 'report') loadReports() }, 300)
      }
    }
    connect()
    return () => { window.clearTimeout(retry); if (ws) { ws.onclose = null; ws.close() } }
  }, [loadReports, loadState, loadField, notify])

  const plan = state ? (view === 'active' ? state.active : state.manual) : null
  const times = plan?.timeline.times_min ?? []
  useEffect(() => {
    if (!playing) return
    timer.current = window.setInterval(() => setTimeIdx((i) => (i + 1 >= times.length ? 0 : i + 1)), 160)
    return () => { if (timer.current) window.clearInterval(timer.current) }
  }, [playing, times.length])

  async function setClock(v: string) {
    const [h, m] = v.split(':').map(Number)
    if (Number.isNaN(h)) return
    await api('/demo/clock', { method: 'POST', json: { now_min: h * 60 + m } }).catch((e) => notify(e.message, 'err'))
    loadState()
  }
  async function resetDemo() {
    if (!confirm('Reset the demo? All schedules, reports, calibration runs and disruptions for today will be cleared.')) return
    await api('/demo/reset', { method: 'POST', timeoutMs: 60000 }).then(() => { notify('Demo reset'); reloadAll() }).catch((e) => notify(e.message, 'err'))
  }

  if (!state) return <div className="flex h-full items-center justify-center text-ink-2">{error ?? 'Loading network…'}</div>

  const a = state.active?.metrics, m0 = state.manual?.metrics
  const scrubMin = times[Math.min(timeIdx, times.length - 1)] ?? 0
  const ev = state.events_summary

  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-20 flex flex-wrap items-center gap-3 border-b border-line bg-white px-5 py-2.5">
        <Brand subtitle="Water distribution control console" />
        <div className="ml-4 flex items-center gap-2">
          <div className="text-sm font-semibold">{state.network.name}</div>
          {state.network.synthetic && <SyntheticBadge />}
        </div>
        <div className="ml-auto flex items-center gap-3 text-xs">
          <span className="text-ink-3">Service date <b className="text-ink">{state.service_date}</b></span>
          {state.demo_mode ? (
            <label className="flex items-center gap-1.5 rounded-lg border border-line px-2 py-1" title="Demo service clock: controls which valve events are in the past">
              <span className="font-semibold text-warn-700">Demo clock</span>
              <input type="time" step={300} value={fmtMin(state.now_min)} onChange={(e) => setClock(e.target.value)} className="num font-semibold" />
            </label>
          ) : <span className="num">Now {fmtMin(state.now_min)}</span>}
          <span className={`chip ${live ? 'bg-ok-50 text-ok-700' : 'bg-canvas text-ink-3'}`}><span className={`h-1.5 w-1.5 rounded-full ${live ? 'bg-ok-500' : 'bg-ink-3'}`} />{live ? 'Live' : 'Reconnecting'}</span>
          {state.demo_mode && <button className="btn-ghost px-2.5 py-1 text-xs" onClick={resetDemo}>Reset demo</button>}
          <button className="text-ink-2 underline" onClick={onLogout}>Sign out</button>
        </div>
      </header>

      <main className="flex-1 space-y-3 p-4">
        {/* KPI strip: live plan vs manual baseline (all simulated) */}
        <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" aria-label="Performance metrics (simulated)">
          <Kpi label="Weighted Jain J_w" value={num(a?.jain_w)} sub={<>manual {num(m0?.jain_w)}</>} title="Population-weighted Jain fairness index (1 = perfectly equal)" />
          <Kpi label="Mean satisfaction" value={pct(a?.mean_s, 1)} sub={<>manual {pct(m0?.mean_s, 1)}</>} />
          <Kpi label="Min zone satisfaction" value={pct(a?.min_zone_s, 1)} tone={(a?.min_zone_s ?? 0) < 0.6 ? 'warn' : 'ok'} sub={<>manual {pct(m0?.min_zone_s, 1)} · lifeline 60%</>} />
          <Kpi label="Dry nodes" value={String(a?.dry_nodes ?? '—')} tone={(a?.dry_nodes ?? 0) > 0 ? 'dry' : 'ok'} sub={<>manual {m0?.dry_nodes ?? '—'} · of {a?.nodes} streets</>} />
          <Kpi label="Valve events on time" value={`${ev.on_time}/${ev.total}`} sub={<>{ev.done} done · {ev.cant_do} can’t do</>} tone={ev.cant_do ? 'warn' : 'ink'} />
          <Kpi label="Water deficit" value={litres(a?.deficit_l)} sub={<>of {litres(a?.required_l)} required · simulated</>} />
        </section>

        <section className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_420px]">
          <div className="space-y-3">
            <div className="panel p-2">
              <div className="flex flex-wrap items-center gap-2 px-1 pb-2">
                <div className="flex rounded-lg bg-canvas p-0.5 text-xs font-semibold">
                  {(['active', 'manual'] as const).map((v) => (
                    <button key={v} onClick={() => setView(v)} className={`rounded-md px-2.5 py-1 ${view === v ? 'bg-white shadow-sm' : 'text-ink-2'}`}>{v === 'active' ? 'Live plan' : 'Manual baseline'}</button>
                  ))}
                </div>
                <button onClick={() => setPlaying((p) => !p)} className="btn-ghost px-2 py-1 text-xs" aria-label={playing ? 'Pause' : 'Play day'}>{playing ? '❚❚ Pause' : '▶ Play day'}</button>
                <input aria-label="Time of day" type="range" min={0} max={Math.max(0, times.length - 1)} value={timeIdx} onChange={(e) => { setPlaying(false); setTimeIdx(Number(e.target.value)) }} className="min-w-[200px] flex-1 accent-[#1f6fc5]" />
                <span className="num w-12 text-sm font-bold">{fmtMin(scrubMin)}</span>
                <span className="text-[11px] text-ink-3">supply {fmtMin(state.source.window_min[0])}–{fmtMin(state.source.window_min[1])}</span>
              </div>
              <div className="h-[460px]">
                <MapView state={state} plan={plan} timeIdx={timeIdx} reports={reports?.reports ?? []} routes={routes} tankers={tankers.tasks} selectedZone={zone} onSelectZone={setZone} />
              </div>
            </div>

            <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
              <div className="panel p-3">
                <div className="mb-2 flex items-center justify-between"><h2 className="text-sm font-bold">Valve schedule — manual vs live plan</h2><span className="text-[11px] text-ink-3">hover bars for details</span></div>
                <ScheduleGantt state={state} manual={state.manual} plan={state.active} nowMin={state.now_min} scrubMin={scrubMin} events={state.events} />
              </div>
              <div className="panel p-3">
                <h2 className="text-sm font-bold">Zone satisfaction</h2>
                <ZoneBars manual={state.manual} plan={state.active} lifeline={state.assumptions.lifeline_s} />
                <p className="text-[11px] leading-snug text-ink-3">End-of-day S = min(1, delivered/required), EPANET 2.2 pressure-dependent demand, calibrated multipliers{state.disruptions.length ? `, ${state.disruptions.length} active disruption(s)` : ''}.</p>
              </div>
            </div>
          </div>

          <aside className="panel flex min-h-[600px] flex-col">
            <nav className="flex border-b border-line px-1" role="tablist">
              {TABS.map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                  className={`relative px-2.5 py-2.5 text-xs font-semibold ${tab === t ? 'text-ink' : 'text-ink-3 hover:text-ink-2'}`}>
                  {t}
                  {t === 'Reports' && reports?.total ? <span className="num ml-1 rounded-full bg-water-100 px-1.5 text-[10px] text-water-700">{reports.total}</span> : null}
                  {t === 'Tankers' && tankers.tasks.some((x) => x.status === 'recommended') ? <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-warn-500 align-middle" /> : null}
                  {tab === t && <motion.span layoutId="tab" className="absolute inset-x-1 bottom-0 h-0.5 rounded bg-water-500" />}
                </button>
              ))}
            </nav>
            <div className="flex-1 overflow-auto p-3">
              {tab === 'Plan' && <PlanPanel state={state} reload={reloadAll} notify={notify} />}
              {tab === 'Reports' && <ReportsPanel state={state} reports={reports} reload={reloadAll} notify={notify} />}
              {tab === 'Calibration' && <CalibrationPanel state={state} reload={reloadAll} notify={notify} />}
              {tab === 'Disruption' && <DisruptionPanel state={state} reload={reloadAll} notify={notify} />}
              {tab === 'Tankers' && <TankerPanel tankers={tankers.tasks} preview={tankers.preview} reload={reloadAll} notify={notify} />}
              {tab === 'Field' && <FieldPanel routes={routes} state={state} reload={reloadAll} notify={notify} />}
            </div>
          </aside>
        </section>

        <footer className="pb-2 text-center text-[11px] text-ink-3">
          JalSamata is a decision-support tool. It does not operate valves or dispatch tankers. All results are hydraulic simulation estimates{state.network.synthetic ? ' on a synthetic network' : ''}, not field measurements.
        </footer>
      </main>

      <div className="fixed bottom-4 right-4 z-30 flex w-[340px] flex-col gap-2" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div key={t.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              className={`rounded-lg border px-3 py-2 text-xs font-medium shadow-md ${t.kind === 'err' ? 'border-dry-500/30 bg-dry-50 text-dry-700' : 'border-line bg-white text-ink'}`}>{t.msg}</motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  )
}
