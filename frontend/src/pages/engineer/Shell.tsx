import { AnimatePresence, motion } from 'framer-motion'
import {
  Bell, BookOpen, CalendarClock, ChevronDown, Database, ExternalLink, LayoutDashboard, LifeBuoy, LogOut, Menu,
  MessageSquareWarning, RotateCcw, ScrollText, Search, Smartphone, X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { BrandMark, DataBadge } from '../../components/Brand'
import { api, getSession, wsUrl } from '../../lib/api'
import { fmtMin } from '../../lib/format'
import { Ctx, useEngineer, type EngineerCtx, type Focus, type LiveEvent } from './context'
import type { NetworkRow, State } from './types'

const NET_KEY = 'jalsamata.network'
const NOTE_KEY = 'jalsamata.notifications'

const NAV = [
  { to: '/engineer', end: true, label: 'Overview', icon: LayoutDashboard, title: 'Network overview' },
  { to: '/engineer/reports', label: 'Resident reports', icon: MessageSquareWarning, title: 'Resident reports' },
  { to: '/engineer/schedules', label: 'Schedules', icon: CalendarClock, title: 'Schedules' },
  { to: '/engineer/audit', label: 'Audit log', icon: ScrollText, title: 'Audit log' },
  { to: '/engineer/data', label: 'Data & methods', icon: Database, title: 'Data & methods' },
  { to: '/engineer/help', label: 'Help', icon: LifeBuoy, title: 'Help & guide' },
] as const

type Note = { id: string; ts: number; title: string; body?: string; kind: 'info' | 'ok' | 'warn' | 'err'; href?: string; read: boolean }
type Toast = { id: number; msg: string; kind: 'ok' | 'err' }

/** Map a console WebSocket message to a human notification (null = not worth notifying). */
function toNote(m: Record<string, unknown>): Omit<Note, 'id' | 'ts' | 'read'> | null {
  switch (m.type) {
    case 'report': return { title: `Report · ${String(m.street_code).toUpperCase()}`, body: `${String(m.category).replace('_', ' ')} via ${m.channel}`, kind: m.category === 'no_water' ? 'warn' : 'info', href: '/engineer/reports' }
    case 'schedule_activated': return { title: `Schedule #${m.schedule_id} is live`, body: String(m.reason ?? ''), kind: 'ok', href: '/engineer/schedules' }
    case 'step_completed': return { title: 'Valve operation recorded', body: `${m.event ?? ''} · ${m.status ?? ''}`, kind: m.status === 'cant_do' ? 'warn' : 'ok', href: '/engineer' }
    case 'calibration_done': return { title: 'Calibration finished', body: `Run #${m.run_id}: demand multipliers updated`, kind: 'ok', href: '/engineer' }
    case 'disruption_replanned': return { title: 'Disruption re-plan ready', body: `Disruption #${m.disruption_id}`, kind: 'warn', href: '/engineer' }
    case 'job_done': return { title: `${String(m.kind)} job finished`, kind: 'ok' }
    case 'job_failed': return { title: `${String(m.kind)} job failed`, body: String(m.error ?? ''), kind: 'err' }
    case 'reports_injected': return { title: `${m.added} synthetic reports injected`, kind: 'info', href: '/engineer/reports' }
    case 'reset': return { title: 'Demo reset', kind: 'info' }
    default: return null
  }
}

export function Shell({ children, onLogout }: { children: ReactNode; onLogout: () => void }) {
  const nav = useNavigate()
  const loc = useLocation()
  const [nid, setNid] = useState<number>(() => Number(localStorage.getItem(NET_KEY)) || 1)
  const [networks, setNetworks] = useState<NetworkRow[]>([])
  const [state, setState] = useState<State | null>(null)
  const [stateError, setStateError] = useState<string | null>(null)
  const [live, setLive] = useState(false)
  const [lastEvent, setLastEvent] = useState<LiveEvent | null>(null)
  const [focus, setFocusState] = useState<Focus | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [notes, setNotes] = useState<Note[]>(() => { try { return JSON.parse(localStorage.getItem(NOTE_KEY) ?? '[]') } catch { return [] } })
  const [drawer, setDrawer] = useState(false)
  const seq = useRef(0)
  const username = getSession()?.username ?? 'engineer'

  useEffect(() => { localStorage.setItem(NOTE_KEY, JSON.stringify(notes.slice(0, 40))) }, [notes])
  useEffect(() => setDrawer(false), [loc.pathname])

  const notify = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, msg, kind }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000)
  }, [])

  const loadNetworks = useCallback(() => api<NetworkRow[]>('/networks').then(setNetworks).catch(() => {}), [])
  useEffect(() => { loadNetworks() }, [loadNetworks])

  const reloadState = useCallback(async () => {
    try { setState(await api<State>(`/networks/${nid}/state`)); setStateError(null) }
    catch (e) {
      if ((e as { status?: number }).status === 404 && nid !== 1) { localStorage.removeItem(NET_KEY); setNid(1); return }
      setStateError((e as Error).message)
      if (!getSession()) onLogout()
    }
  }, [nid, onLogout])
  useEffect(() => { reloadState() }, [reloadState])

  const switchNetwork = useCallback((id: number) => {
    if (id === nid) return
    localStorage.setItem(NET_KEY, String(id))
    setState(null); setFocusState(null); setNid(id)
  }, [nid])

  const setFocus = useCallback((f: Omit<Focus, 'seq'>) => { seq.current += 1; setFocusState({ ...f, seq: seq.current }) }, [])

  // one live channel for the whole console
  useEffect(() => {
    let ws: WebSocket | null = null
    let retry: number | undefined
    let debounce: number | undefined
    let alive = true
    let delay = 2000
    const connect = () => {
      if (!alive || getSession()?.role !== 'engineer') return
      ws = new WebSocket(wsUrl('/ws/console'))
      ws.onopen = () => { setLive(true); delay = 2000 }
      ws.onclose = () => {
        setLive(false)
        if (!alive) return
        // A rejected socket gives no status code, so check the token over HTTP: a 401 clears
        // the session (-> login screen) and stops reconnecting. Otherwise back off up to 30 s.
        api('/networks').then(() => {
          if (alive && getSession()?.role === 'engineer') retry = window.setTimeout(connect, delay)
          delay = Math.min(delay * 2, 30000)
        }, () => {
          if (alive && getSession()?.role === 'engineer') retry = window.setTimeout(connect, delay)
          delay = Math.min(delay * 2, 30000)
        })
      }
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data)
        if (m.type === 'ping' || m.type === 'job_progress') return
        seq.current += 1
        setLastEvent({ seq: seq.current, type: m.type, data: m })
        const n = toNote(m)
        if (n) {
          setNotes((xs) => [{ ...n, id: `${Date.now()}-${Math.random()}`, ts: Date.now(), read: false }, ...xs].slice(0, 40))
          if (m.type === 'report') notify(`New report · ${String(m.street_code).toUpperCase()} · ${String(m.category).replace('_', ' ')} (${m.channel})`)
        }
        if (m.type === 'reset') loadNetworks()
        if (m.type !== 'report') {
          window.clearTimeout(debounce)
          debounce = window.setTimeout(() => { reloadState() }, 300)
        }
      }
    }
    connect()
    return () => { alive = false; window.clearTimeout(retry); window.clearTimeout(debounce); if (ws) { ws.onclose = null; ws.close() } }
  }, [notify, reloadState, loadNetworks])

  const ctx: EngineerCtx = { nid, networks, switchNetwork, state, stateError, reloadState, live, lastEvent, notify, focus, setFocus, username }
  const current = NAV.find((n) => ('end' in n && n.end ? loc.pathname.replace(/\/$/, '') === n.to : loc.pathname.startsWith(n.to)))

  async function resetDemo() {
    if (!confirm('Reset the demo? All schedules, reports, calibration runs and disruptions for today will be cleared.')) return
    try {
      await api('/demo/reset', { method: 'POST', timeoutMs: 90000 })
      notify('Demo reset'); await loadNetworks(); await reloadState()
    } catch (e) { notify((e as Error).message, 'err') }
  }

  const sidebar = (
    <nav aria-label="Console" className="flex h-full flex-col bg-navy-900 text-white">
      <div className="contours flex items-center gap-2.5 px-5 py-5">
        <BrandMark size={32} />
        <div className="leading-tight">
          <div className="text-[16px] font-extrabold tracking-tight">Jal<span className="text-water-300">Samata</span></div>
          <div className="text-[11px] text-white/55">Engineer console</div>
        </div>
      </div>
      <div className="mt-2 space-y-0.5 px-3">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={'end' in n ? n.end : false}
            className={({ isActive }) => `group relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-[13px] font-semibold transition-colors ${isActive ? 'bg-white/10 text-white' : 'text-white/65 hover:bg-white/5 hover:text-white'}`}>
            {({ isActive }) => (<>
              {isActive && <motion.span layoutId="nav-active" className="absolute inset-y-1.5 left-0 w-[3px] rounded-r bg-water-300" />}
              <n.icon size={17} strokeWidth={2} aria-hidden="true" />
              {n.label}
            </>)}
          </NavLink>
        ))}
      </div>
      <div className="mt-6 px-6 text-[10px] font-bold uppercase tracking-[0.12em] text-white/35">Field surfaces</div>
      <div className="mt-1 space-y-0.5 px-3">
        <a href="/valveman" target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-semibold text-white/65 hover:bg-white/5 hover:text-white">
          <Smartphone size={17} aria-hidden="true" />Valveman app<ExternalLink size={12} className="ml-auto opacity-50" aria-hidden="true" />
        </a>
        <a href={state?.nodes[0] ? `/r/${state.nodes[0].street_code}` : '/r/g5'} target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-semibold text-white/65 hover:bg-white/5 hover:text-white">
          <BookOpen size={17} aria-hidden="true" />Resident page<ExternalLink size={12} className="ml-auto opacity-50" aria-hidden="true" />
        </a>
      </div>
      <div className="mt-auto p-4">
        <div className="rounded-xl bg-white/5 p-3 text-[11px] leading-relaxed text-white/60">
          Decision support only. Valves are operated by people; tankers need your approval.
        </div>
      </div>
    </nav>
  )

  return (
    <Ctx.Provider value={ctx}>
      <div className="flex min-h-full">
        <aside className="sticky top-0 hidden h-screen w-[236px] shrink-0 lg:block">{sidebar}</aside>
        <AnimatePresence>
          {drawer && (
            <motion.div className="fixed inset-0 z-40 flex lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              <div className="w-[260px]">{sidebar}</div>
              <button aria-label="Close menu" className="flex-1 bg-navy-900/40" onClick={() => setDrawer(false)} />
            </motion.div>
          )}
        </AnimatePresence>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-white/90 px-4 py-2.5 backdrop-blur lg:px-6">
            <button className="rounded-lg p-1.5 text-ink-2 hover:bg-canvas lg:hidden" aria-label="Open menu" onClick={() => setDrawer(true)}><Menu size={20} /></button>
            <div className="min-w-0">
              <h1 className="truncate text-[17px] font-extrabold tracking-tight">{current?.title ?? 'Console'}</h1>
            </div>
            <div className="flex min-w-0 items-center gap-2">
              {networks.length > 1 ? (
                <select aria-label="Network" value={nid} onChange={(e) => switchNetwork(Number(e.target.value))} className="input max-w-[220px] py-1 font-semibold">
                  {networks.map((n) => <option key={n.id} value={n.id}>{n.area ? n.area.name : n.name.replace(' (synthetic)', '')}</option>)}
                </select>
              ) : state && <span className="text-sm font-semibold">{state.network.name}</span>}
              {state && <span className="hidden xl:inline-flex"><DataBadge dataClass={state.network.data_class} /></span>}
            </div>
            <div className="ml-auto flex items-center gap-2">
              <GlobalSearch />
              {state?.demo_mode && <DemoClock />}
              <span className={`chip ${live ? 'bg-ok-50 text-ok-700' : 'bg-canvas text-ink-3'}`} title={live ? 'Live updates connected' : 'Reconnecting to live updates'}>
                <span className={`h-1.5 w-1.5 rounded-full ${live ? 'animate-pulse bg-ok-500' : 'bg-ink-3'}`} />{live ? 'Live' : 'Reconnecting'}
              </span>
              <Notifications notes={notes} setNotes={setNotes} onOpen={(n) => n.href && nav(n.href)} />
              <UserMenu username={username} demo={!!state?.demo_mode} onReset={resetDemo} onLogout={onLogout} />
            </div>
          </header>
          <main className="min-w-0 flex-1">{children}</main>
        </div>
      </div>

      <div className="fixed bottom-4 right-4 z-50 flex w-[340px] flex-col gap-2" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div key={t.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              className={`pop px-3 py-2 text-xs font-medium ${t.kind === 'err' ? 'border-dry-500/30 bg-dry-50 text-dry-700' : 'text-ink'}`}>{t.msg}</motion.div>
          ))}
        </AnimatePresence>
      </div>
    </Ctx.Provider>
  )
}

function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close() }
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('mousedown', h); document.addEventListener('keydown', k)
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k) }
  }, [open, close])
  return ref
}

function DemoClock() {
  const { state, reloadState, notify } = useEngineer()
  if (!state) return null
  async function set(v: string) {
    const [h, m] = v.split(':').map(Number)
    if (Number.isNaN(h) || Number.isNaN(m)) return
    try { await api('/demo/clock', { method: 'POST', json: { now_min: h * 60 + m } }); await reloadState() }
    catch (e) { notify((e as Error).message, 'err') }
  }
  return (
    <label className="hidden items-center gap-1.5 rounded-lg border border-line px-2 py-1 text-xs md:flex" title="Demo service clock: controls which valve events are in the past">
      <span className="font-bold text-warn-700">Demo clock</span>
      <input aria-label="Demo clock" type="time" step={300} value={fmtMin(state.now_min)} onChange={(e) => set(e.target.value)} className="num font-semibold" />
    </label>
  )
}

/** Search streets, zones and valves of the current network; selecting one focuses the map. */
function GlobalSearch() {
  const { state, setFocus } = useEngineer()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState(0)
  const ref = useOutside(open, () => setOpen(false))
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (e.key === '/' && t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA' && t.tagName !== 'SELECT') { e.preventDefault(); input.current?.focus() }
    }
    document.addEventListener('keydown', k)
    return () => document.removeEventListener('keydown', k)
  }, [])
  const results = useMemo(() => {
    if (!state || q.trim().length < 1) return []
    const s = q.trim().toLowerCase()
    const zoneName = (c: string) => state.zones.find((z) => z.code === c)?.name ?? c
    const out: { kind: string; label: string; sub: string; lon: number; lat: number; zone?: string }[] = []
    for (const z of state.zones) {
      if (`zone ${z.code} ${z.name}`.toLowerCase().includes(s)) {
        const ns = state.nodes.filter((n) => n.zone === z.code)
        out.push({ kind: 'Zone', label: `Zone ${z.code} · ${z.name}`, sub: `${ns.length} streets · valve ${z.valve.replace('V_', 'V-')}`, lon: ns.reduce((a, n) => a + n.lon, 0) / ns.length, lat: ns.reduce((a, n) => a + n.lat, 0) / ns.length, zone: z.code })
      }
    }
    for (const v of state.valves) if (`${v.code} ${v.code.replace('V_', 'V-')} ${v.landmark}`.toLowerCase().includes(s)) out.push({ kind: 'Valve', label: v.code.replace('V_', 'V-'), sub: v.landmark, lon: v.lon, lat: v.lat, zone: v.zone })
    for (const n of state.nodes) if (`${n.street_code} ${n.street_name}`.toLowerCase().includes(s)) out.push({ kind: 'Street', label: n.street_name, sub: `${n.street_code.toUpperCase()} · zone ${n.zone} · ${zoneName(n.zone)}`, lon: n.lon, lat: n.lat, zone: n.zone })
    return out.slice(0, 8)
  }, [q, state])
  function pick(i: number) {
    const r = results[i]
    if (!r) return
    setFocus({ lon: r.lon, lat: r.lat, zone: r.zone, label: r.label })
    setOpen(false); setQ('')
    nav('/engineer')
  }
  return (
    <div ref={ref} className="relative hidden md:block">
      <div className="flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1.5 focus-within:border-water-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-water-100">
        <Search size={15} className="text-ink-3" aria-hidden="true" />
        <input ref={input} value={q} placeholder="Search streets, valves…" aria-label="Search streets, zones and valves"
          onChange={(e) => { setQ(e.target.value); setOpen(true); setSel(0) }} onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(x + 1, results.length - 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(x - 1, 0)) }
            if (e.key === 'Enter') { e.preventDefault(); pick(sel) }
          }}
          className="w-[150px] bg-transparent text-sm outline-none placeholder:text-ink-3 2xl:w-[230px]" />
        <kbd className="rounded border border-line bg-white px-1 text-[10px] text-ink-3">/</kbd>
      </div>
      {open && q.trim() && (
        <div className="pop absolute right-0 top-full z-40 mt-1.5 w-[340px] overflow-hidden" role="listbox">
          {results.length === 0 && <div className="px-3 py-3 text-xs text-ink-3">No street, zone or valve matches “{q}”.</div>}
          {results.map((r, i) => (
            <button key={`${r.kind}-${r.label}-${i}`} role="option" aria-selected={i === sel} onMouseEnter={() => setSel(i)} onClick={() => pick(i)}
              className={`flex w-full items-start gap-2.5 px-3 py-2 text-left ${i === sel ? 'bg-water-50' : ''}`}>
              <span className="mt-0.5 w-11 shrink-0 rounded bg-canvas px-1 py-0.5 text-center text-[10px] font-bold uppercase text-ink-3">{r.kind}</span>
              <span className="min-w-0"><span className="block truncate text-sm font-semibold">{r.label}</span><span className="block truncate text-[11px] text-ink-3">{r.sub}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Notifications({ notes, setNotes, onOpen }: { notes: Note[]; setNotes: (f: (n: Note[]) => Note[]) => void; onOpen: (n: Note) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useOutside(open, () => setOpen(false))
  const unread = notes.filter((n) => !n.read).length
  const dot = { info: 'bg-water-500', ok: 'bg-ok-500', warn: 'bg-warn-500', err: 'bg-dry-500' }
  return (
    <div ref={ref} className="relative">
      <button aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} onClick={() => setOpen((o) => !o)} className="relative rounded-lg p-1.5 text-ink-2 hover:bg-canvas">
        <Bell size={18} />
        {unread > 0 && <span className="num absolute -right-0.5 -top-0.5 min-w-[16px] rounded-full bg-dry-500 px-1 text-center text-[10px] font-bold leading-4 text-white">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="pop absolute right-0 top-full z-40 mt-1.5 w-[340px]">
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <b className="text-sm">Notifications</b>
            <div className="flex gap-3 text-[11px] font-semibold text-water-700">
              <button disabled={!unread} onClick={() => setNotes((ns) => ns.map((n) => ({ ...n, read: true })))} className="disabled:text-ink-3">Mark all read</button>
              <button disabled={!notes.length} onClick={() => setNotes(() => [])} className="disabled:text-ink-3">Clear</button>
            </div>
          </div>
          <div className="max-h-[380px] overflow-auto">
            {notes.length === 0 && <div className="px-3 py-6 text-center text-xs text-ink-3">No notifications yet. Live events (reports, activations, field operations, calibrations) appear here.</div>}
            {notes.map((n) => (
              <button key={n.id} onClick={() => { setNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, read: true } : x))); onOpen(n); setOpen(false) }}
                className={`flex w-full gap-2.5 border-b border-line/70 px-3 py-2 text-left last:border-0 hover:bg-canvas ${n.read ? 'opacity-70' : ''}`}>
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dot[n.kind]}`} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold">{n.title}</span>
                  {n.body && <span className="block truncate text-[11px] text-ink-3">{n.body}</span>}
                </span>
                <span className="num shrink-0 text-[10px] text-ink-3">{new Date(n.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function UserMenu({ username, demo, onReset, onLogout }: { username: string; demo: boolean; onReset: () => void; onLogout: () => void }) {
  const [open, setOpen] = useState(false)
  const ref = useOutside(open, () => setOpen(false))
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} aria-label="Account menu" aria-expanded={open} className="flex items-center gap-1.5 rounded-lg py-1 pl-1 pr-1.5 hover:bg-canvas">
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-navy-800 text-xs font-bold uppercase text-white">{username.slice(0, 2)}</span>
        <ChevronDown size={14} className="text-ink-3" />
      </button>
      {open && (
        <div className="pop absolute right-0 top-full z-40 mt-1.5 w-[230px] py-1" role="menu">
          <div className="border-b border-line px-3 py-2">
            <div className="text-sm font-bold">{username}</div>
            <div className="text-[11px] text-ink-3">Engineer · full console access</div>
          </div>
          {demo && <button role="menuitem" onClick={() => { setOpen(false); onReset() }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-canvas"><RotateCcw size={15} />Reset demo data</button>}
          <button role="menuitem" onClick={onLogout} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-canvas"><LogOut size={15} />Sign out</button>
        </div>
      )}
    </div>
  )
}

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="h-title">{title}</h2>{sub && <p className="mt-0.5 max-w-3xl text-sm text-ink-2">{sub}</p>}</div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="flex flex-col items-center justify-center gap-1 px-6 py-12 text-center text-sm text-ink-3"><X size={18} className="opacity-40" />{children}</div>
}
