import { Eye, EyeOff, Gauge, Route as RouteIcon, ShieldCheck } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, login, type Session } from '../lib/api'
import { Brand, BrandMark } from './Brand'

export function Login({ role, onDone, hint }: { role: 'engineer' | 'valveman'; onDone: (s: Session) => void; hint?: string }) {
  const [u, setU] = useState('')
  const [p, setP] = useState('')
  const [show, setShow] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!u.trim() || !p) { setErr('Enter both fields.'); return }
    setBusy(true)
    setErr(null)
    try {
      const s = await login(u.trim(), p)
      if (s.role !== role) {
        setErr(role === 'engineer' ? 'This account is not an engineer account.' : 'This account is not a valveman account.')
        return
      }
      onDone(s)
    } catch (e) {
      setErr(e instanceof ApiError ? (e.status === 401 ? 'Wrong username or password.' : e.message) : 'Cannot reach the server. Check your connection.')
    } finally {
      setBusy(false)
    }
  }

  const big = role === 'valveman'
  const form = (
    <form onSubmit={submit} noValidate className={big ? 'w-full max-w-sm' : 'w-full max-w-[360px]'}>
      {big ? <Brand subtitle="Valveman route card" /> : <div className="lg:hidden"><Brand subtitle="Engineer console" /></div>}
      <h1 className={`mt-8 font-extrabold tracking-tight ${big ? 'text-3xl' : 'text-2xl'}`}>Sign in</h1>
      <p className="mt-1 text-sm text-ink-2">{big ? 'Use the ID and PIN from your supervisor.' : 'Water distribution control console.'}</p>
      <label className="mt-6 block">
        <span className="label">{big ? 'Valveman ID' : 'Username'}</span>
        <input value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" autoCapitalize="none" required aria-invalid={!!err}
          className={`input mt-1 w-full ${big ? 'py-3 text-xl' : 'py-2.5'}`} />
      </label>
      <label className="mt-3 block">
        <span className="label">{big ? 'PIN' : 'Password'}</span>
        <span className="relative mt-1 block">
          <input value={p} onChange={(e) => setP(e.target.value)} type={show ? 'text' : 'password'} required aria-invalid={!!err}
            inputMode={big ? 'numeric' : undefined} autoComplete="current-password"
            className={`input w-full pr-10 ${big ? 'py-3 text-xl tracking-widest' : 'py-2.5'}`} />
          <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide' : 'Show'} className="absolute inset-y-0 right-2 flex items-center text-ink-3 hover:text-ink">{show ? <EyeOff size={17} /> : <Eye size={17} />}</button>
        </span>
      </label>
      {err && <p className="mt-3 rounded-lg bg-dry-50 px-3 py-2 text-sm font-medium text-dry-700" role="alert">{err}</p>}
      <button disabled={busy} className={`btn-primary mt-5 w-full ${big ? 'py-3.5 text-lg' : 'py-2.5'}`}>{busy ? 'Signing in…' : 'Sign in'}</button>
      {hint && <p className="mt-4 rounded-lg border border-dashed border-line bg-canvas p-2.5 text-xs text-ink-2">{hint}</p>}
      <p className="mt-6 text-xs text-ink-3"><Link to="/" className="font-semibold text-water-700 hover:underline">← Back to JalSamata</Link></p>
    </form>
  )

  if (big) return <div className="flex min-h-full items-center justify-center bg-white p-6">{form}</div>

  return (
    <div className="grid min-h-full lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      <div className="contours relative hidden flex-col justify-between overflow-hidden bg-navy-900 p-10 text-white lg:flex">
        <div className="flex items-center gap-2.5"><BrandMark size={34} /><span className="text-lg font-extrabold tracking-tight">Jal<span className="text-water-300">Samata</span></span></div>
        <div>
          <h2 className="max-w-md text-[34px] font-extrabold leading-[1.1] tracking-tight">Fair water for the tail end of every network.</h2>
          <ul className="mt-8 space-y-4 text-[14px] text-white/75">
            <li className="flex gap-3"><Gauge size={19} className="mt-0.5 shrink-0 text-water-300" />EPANET pressure-dependent hydraulics on real streets and terrain.</li>
            <li className="flex gap-3"><RouteIcon size={19} className="mt-0.5 shrink-0 text-water-300" />Schedules that valvemen can actually ride, with offline route cards.</li>
            <li className="flex gap-3"><ShieldCheck size={19} className="mt-0.5 shrink-0 text-water-300" />Decision support only: people operate valves, engineers approve tankers.</li>
          </ul>
        </div>
        <p className="text-[11px] text-white/40">Simulation estimates, not meter readings. Basemap and data credits in the console.</p>
      </div>
      <div className="flex items-center justify-center bg-white p-6">{form}</div>
    </div>
  )
}
