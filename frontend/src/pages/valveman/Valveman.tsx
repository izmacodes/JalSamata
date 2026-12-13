import { AnimatePresence, motion } from 'framer-motion'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { BrandMark } from '../../components/Brand'
import { Login } from '../../components/Login'
import { ApiError, api, getSession, setSession, wsUrl } from '../../lib/api'
import { fmtMin, metres, turnsLabel, uuid } from '../../lib/format'
import { cacheRoute, cachedRoute, enqueue, flush, getQueue, type QueuedOp, type RoutePayload, type Step } from './offline'

const REASONS = [
  { code: 'stuck', label: 'Valve stuck' },
  { code: 'blocked', label: 'Blocked (vehicle / debris)' },
  { code: 'no_access', label: 'No access' },
  { code: 'other', label: 'Other' },
] as const

export function ValvemanEntry() {
  const s = getSession()
  const nav = useNavigate()
  if (s?.role === 'valveman' && s.valveman_id) return <Navigate to={`/valveman/${s.valveman_id}`} replace />
  return <Login role="valveman" hint="Demo ward: vm1 / 1111 or vm2 / 2222 · Saptapur, Dharwad: vm3 / 3333 or vm4 / 4444" onDone={(x) => nav(`/valveman/${x.valveman_id}`, { replace: true })} />
}

type BIPEvent = Event & { prompt: () => Promise<void> }

export default function Valveman() {
  const { id } = useParams()
  const vm = Number(id)
  const session = getSession()
  const nav = useNavigate()
  const [data, setData] = useState<RoutePayload | null>(null)
  const [fetchedAt, setFetchedAt] = useState<number>(0)
  const [queue, setQueue] = useState<QueuedOp[]>([])
  const [online, setOnline] = useState(navigator.onLine)
  const [source, setSource] = useState<'network' | 'cache' | null>(null)
  const [reasonOpen, setReasonOpen] = useState(false)
  const [notice, setNotice] = useState<RoutePayload['route'] | null>(null)
  const [tick, setTick] = useState(Date.now())
  const [error, setError] = useState<string | null>(null)
  const [installEvt, setInstallEvt] = useState<BIPEvent | null>(null)
  const ackKey = `jalsamata.ack.${vm}`
  const lastVersion = useRef<number | null>(null)

  const refreshQueue = useCallback(async () => setQueue(await getQueue(vm)), [vm])

  const load = useCallback(async () => {
    try {
      const r = await api<RoutePayload>(`/valveman/${vm}/route`, { timeoutMs: 8000 })
      await cacheRoute(vm, r)
      setData(r)
      setFetchedAt(Date.now())
      setSource('network')
      setError(null)
      const v = r.route?.version ?? 0
      const acked = Number(localStorage.getItem(ackKey) || 0)
      if (!acked) localStorage.setItem(ackKey, String(v))
      else if (v > acked && r.route) setNotice(r.route)
      lastVersion.current = v
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        setSession(null)
        nav('/valveman', { replace: true })
        return
      }
      const c = await cachedRoute(vm)
      if (c) {
        setData(c.payload)
        setFetchedAt(c.fetched_at)
        setSource('cache')
      } else setError('No route downloaded yet. Connect to the internet once to download today’s route.')
    }
  }, [vm, ackKey, nav])

  const sync = useCallback(async () => {
    if (!navigator.onLine) return
    const r = await flush(vm)
    await refreshQueue()
    if (r.synced) load()
  }, [vm, load, refreshQueue])

  useEffect(() => {
    load()
    refreshQueue()
    sync()
    const on = () => { setOnline(true); sync(); load() }
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    const iv = setInterval(() => { setTick(Date.now()) }, 1000)
    const poll = setInterval(() => { if (navigator.onLine) { sync(); load() } }, 30000)
    const bip = (e: Event) => { e.preventDefault(); setInstallEvt(e as BIPEvent) }
    window.addEventListener('beforeinstallprompt', bip)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
      window.removeEventListener('beforeinstallprompt', bip)
      clearInterval(iv)
      clearInterval(poll)
    }
  }, [load, sync, refreshQueue])

  // live plan-change notifications
  useEffect(() => {
    if (!online) return
    let ws: WebSocket | null = null
    try {
      ws = new WebSocket(wsUrl(`/ws/valveman/${vm}`))
      ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.type === 'plan_updated') load() }
    } catch { /* polling covers it */ }
    return () => ws?.close()
  }, [online, vm, load])

  const steps: Step[] = useMemo(() => {
    if (!data) return []
    const local = new Map(queue.map((q) => [q.step_id, q]))
    return data.steps.map((s) => {
      const q = local.get(s.id)
      return q && s.status === 'pending' ? { ...s, status: q.status, reason: q.reason } : s
    })
  }, [data, queue])

  const current = steps.find((s) => s.status === 'pending') ?? null
  const doneCount = steps.filter((s) => s.status !== 'pending').length
  const nowMin = data ? data.now_min + (tick - fetchedAt) / 60000 : 0

  async function record(status: 'done' | 'cant_do', reason: string | null = null) {
    if (!current) return
    if (navigator.vibrate) navigator.vibrate(30)
    await enqueue(vm, { op_id: uuid(), step_id: current.id, event_key: current.event_key, status, reason, completed_at: new Date().toISOString() })
    setReasonOpen(false)
    await refreshQueue()
    sync()
  }

  if (!session) return <Navigate to="/valveman" replace />

  const prev = current ? steps[current.seq - 1] : null
  const due = current ? current.target_min - nowMin : 0
  const late = due < -(data?.tolerance_min ?? 10)

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col bg-white">
      {/* status bar */}
      <header className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-2">
          <BrandMark size={24} />
          <div className="leading-tight">
            <div className="text-sm font-bold">{data?.valveman.name ?? 'Valveman'}</div>
            <div className="text-[11px] text-ink-3">Route v{data?.route?.version ?? '–'} · {data?.service_date ?? ''}</div>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs font-semibold">
          <span className={`chip ${online ? 'bg-ok-50 text-ok-700' : 'bg-warn-50 text-warn-700'}`}>
            <span className={`h-2 w-2 rounded-full ${online ? 'bg-ok-500' : 'bg-warn-500'}`} />{online ? 'Online' : 'Offline'}
          </span>
          {queue.length > 0 && <span className="chip bg-water-100 text-water-700">{queue.length} to sync</span>}
        </div>
      </header>

      {source === 'cache' && (
        <div className="bg-warn-50 px-4 py-1.5 text-xs font-medium text-warn-700">Showing saved route (downloaded {new Date(fetchedAt).toLocaleTimeString()})</div>
      )}

      {/* progress */}
      {steps.length > 0 && (
        <div className="px-4 pt-3">
          <div className="flex justify-between text-sm font-semibold"><span>Step {Math.min(doneCount + 1, steps.length)} of {steps.length}</span><span className="num text-ink-3">Now {fmtMin(nowMin)}</span></div>
          <div className="mt-1.5 flex gap-1" aria-hidden="true">
            {steps.map((s) => (
              <div key={s.id} className={`h-2 flex-1 rounded-full ${s.status === 'done' ? 'bg-ok-500' : s.status === 'cant_do' ? 'bg-dry-500' : s === current ? 'bg-water-500' : 'bg-line'}`} />
            ))}
          </div>
        </div>
      )}

      <main className="flex flex-1 flex-col px-4 pb-4 pt-3">
        {error && <p className="mt-8 rounded-xl bg-warn-50 p-4 text-base font-medium text-warn-700">{error}</p>}
        {data && !data.route && <p className="mt-8 text-lg font-semibold text-ink-2">No route assigned for today.</p>}

        <AnimatePresence mode="wait">
          {current && (
            <motion.section key={current.id} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }} transition={{ duration: 0.18 }} className="flex flex-1 flex-col">
              <div className="flex items-baseline justify-between">
                <div className="text-5xl font-black tracking-tight">{current.valve.replace('V_', 'V-')}</div>
                <div className="text-right text-sm font-semibold text-ink-2">Zone {current.zone}<br /><span className="font-normal">{current.zone_name}</span></div>
              </div>
              <div className="mt-1 text-base text-ink-2">📍 {current.landmark}</div>

              <div className={`mt-4 rounded-2xl p-4 ${current.action === 'CLOSE' ? 'bg-ink text-white' : 'bg-water-500 text-white'}`}>
                <div className="text-sm font-semibold uppercase tracking-widest opacity-80">Action</div>
                <div className="text-4xl font-black">
                  {current.action === 'SET' ? `OPEN to ${turnsLabel(current.turns)} turns` : current.action}
                </div>
                <div className="mt-1 text-lg font-semibold opacity-90">
                  {current.action === 'CLOSE' ? `Close fully (${turnsLabel(current.turns)} turns)` : `${turnsLabel(current.turns)} of ${current.full_turns} turns`}
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3">
                <div className="rounded-2xl border border-line p-3">
                  <div className="label">Target time</div>
                  <div className="num text-3xl font-bold">{fmtMin(current.target_min)}</div>
                  <div className={`num text-base font-semibold ${late ? 'text-dry-700' : due < 0 ? 'text-warn-700' : 'text-ink-2'}`}>
                    {due >= 0 ? `in ${Math.floor(due)} min ${Math.floor((due % 1) * 60)} s` : late ? `${Math.round(-due)} min late` : `${Math.round(-due)} min past`}
                  </div>
                </div>
                <div className="rounded-2xl border border-line p-3">
                  <div className="label">Travel</div>
                  <div className="num text-3xl font-bold">{Math.round(current.travel_min)} min</div>
                  <div className="text-base font-semibold text-ink-2">{metres(current.travel_m)} {prev ? `from ${prev.valve.replace('V_', 'V-')}` : 'from office'}</div>
                </div>
              </div>

              <a className="mt-2 text-sm font-semibold text-water-700 underline" target="_blank" rel="noreferrer"
                href={`https://www.openstreetmap.org/?mlat=${current.lat}&mlon=${current.lon}#map=18/${current.lat}/${current.lon}`}>Open location in map</a>

              <div className="mt-auto grid gap-3 pt-5">
                <button onClick={() => record('done')} className="min-h-[84px] rounded-2xl bg-ok-500 text-3xl font-black text-white shadow-sm active:scale-[0.99]">✓ Done</button>
                <button onClick={() => setReasonOpen(true)} className="min-h-[64px] rounded-2xl border-2 border-ink bg-white text-xl font-bold text-ink">Can’t do</button>
              </div>
            </motion.section>
          )}
        </AnimatePresence>

        {data?.route && !current && (
          <section className="mt-10 text-center">
            <div className="text-6xl">✓</div>
            <h2 className="mt-2 text-2xl font-bold">Route complete</h2>
            <p className="mt-1 text-ink-2">{steps.filter((s) => s.status === 'done').length} done · {steps.filter((s) => s.status === 'cant_do').length} could not be done</p>
            {queue.length > 0 && <p className="mt-3 font-semibold text-warn-700">{queue.length} updates will sync when you are online.</p>}
          </section>
        )}
      </main>

      <footer className="flex items-center justify-between border-t border-line px-4 py-2 text-xs text-ink-3">
        <button className="underline" onClick={() => { setSession(null); nav('/valveman', { replace: true }) }}>Sign out</button>
        {installEvt && <button className="btn-ghost py-1 text-xs" onClick={() => installEvt.prompt()}>Install app</button>}
        <button className="underline" onClick={() => { sync(); load() }}>Refresh</button>
      </footer>

      {/* can't-do reasons: no text entry needed */}
      <AnimatePresence>
        {reasonOpen && (
          <motion.div className="fixed inset-0 z-20 flex items-end bg-black/40" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setReasonOpen(false)}>
            <motion.div role="dialog" aria-label="Reason" className="mx-auto w-full max-w-md rounded-t-3xl bg-white p-4 pb-6" initial={{ y: 80 }} animate={{ y: 0 }} exit={{ y: 80 }} onClick={(e) => e.stopPropagation()}>
              <h2 className="text-xl font-bold">Why can’t it be done?</h2>
              <div className="mt-3 grid gap-2.5">
                {REASONS.map((r) => (
                  <button key={r.code} onClick={() => record('cant_do', r.code)} className="min-h-[60px] rounded-2xl border-2 border-line text-left text-xl font-bold px-4 active:bg-canvas">{r.label}</button>
                ))}
                <button onClick={() => setReasonOpen(false)} className="min-h-[52px] text-lg font-semibold text-ink-2">Cancel</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* new plan notice */}
      <AnimatePresence>
        {notice && (
          <motion.div className="fixed inset-0 z-30 flex items-center bg-black/50 p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <motion.div role="alertdialog" aria-label="Plan updated" className="mx-auto w-full max-w-md rounded-3xl bg-white p-5" initial={{ scale: 0.95 }} animate={{ scale: 1 }}>
              <div className="chip bg-water-100 text-water-700">NEW PLAN · v{notice.version}</div>
              <h2 className="mt-2 text-2xl font-bold">Your route has changed</h2>
              <ul className="mt-3 max-h-[45vh] space-y-2 overflow-auto">
                {notice.changes.length === 0 && <li className="text-ink-2">Order of steps was updated.</li>}
                {notice.changes.map((c, i) => (
                  <li key={i} className="rounded-xl bg-canvas p-3 text-base">
                    <b>{c.event.replace('V_', 'V-').replace(':open', ' open').replace(':close', ' close')}</b>{' '}
                    {c.change === 'retimed' && <>moved {fmtMin(c.from_min)} → <b>{fmtMin(c.to_min)}</b>{c.from_turns !== c.to_turns ? `, turns ${turnsLabel(c.from_turns ?? 0)} → ${turnsLabel(c.to_turns ?? 0)}` : ''}</>}
                    {c.change === 'added' && <>added at <b>{fmtMin(c.target_min)}</b></>}
                    {c.change === 'removed_or_reassigned' && <>removed / given to another valveman</>}
                  </li>
                ))}
              </ul>
              <button className="btn-primary mt-4 w-full py-3.5 text-lg" onClick={() => { localStorage.setItem(ackKey, String(notice.version)); setNotice(null) }}>OK, understood</button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
