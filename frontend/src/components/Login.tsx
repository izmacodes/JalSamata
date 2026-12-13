import { useState, type FormEvent } from 'react'
import { ApiError, login, type Session } from '../lib/api'
import { Brand } from './Brand'

export function Login({ role, onDone, hint }: { role: 'engineer' | 'valveman'; onDone: (s: Session) => void; hint?: string }) {
  const [u, setU] = useState('')
  const [p, setP] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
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
      setErr(e instanceof ApiError ? e.message : 'Cannot reach the server. Check your connection.')
    } finally {
      setBusy(false)
    }
  }

  const big = role === 'valveman'
  return (
    <div className="flex min-h-full items-center justify-center bg-canvas p-5">
      <form onSubmit={submit} className="panel w-full max-w-sm p-6 shadow-sm">
        <Brand subtitle={role === 'engineer' ? 'Water distribution control console' : 'Valveman route card'} />
        <h1 className={`mt-6 font-bold ${big ? 'text-2xl' : 'text-lg'}`}>Sign in</h1>
        <label className="mt-4 block">
          <span className="label">{big ? 'Valveman ID' : 'Username'}</span>
          <input value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" autoCapitalize="none" required
            className={`mt-1 w-full rounded-lg border border-line px-3 ${big ? 'py-3 text-xl' : 'py-2'}`} />
        </label>
        <label className="mt-3 block">
          <span className="label">{big ? 'PIN' : 'Password'}</span>
          <input value={p} onChange={(e) => setP(e.target.value)} type="password" required
            inputMode={big ? 'numeric' : undefined} autoComplete="current-password"
            className={`mt-1 w-full rounded-lg border border-line px-3 ${big ? 'py-3 text-xl tracking-widest' : 'py-2'}`} />
        </label>
        {err && <p className="mt-3 text-sm font-medium text-dry-700" role="alert">{err}</p>}
        <button disabled={busy} className={`btn-primary mt-5 w-full ${big ? 'py-3.5 text-lg' : ''}`}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {hint && <p className="mt-4 rounded-lg bg-canvas p-2.5 text-xs text-ink-2">{hint}</p>}
      </form>
    </div>
  )
}
