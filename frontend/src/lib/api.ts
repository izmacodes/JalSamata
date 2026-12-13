// Minimal typed fetch wrapper. All API routes live under /api (proxied by Vite in dev).
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const TOKEN_KEY = 'jalsamata.token'
const SESSION_KEY = 'jalsamata.session'

export type Session = { token: string; role: 'engineer' | 'valveman'; valveman_id: number | null; username: string }

export function getSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    return raw ? (JSON.parse(raw) as Session) : null
  } catch {
    return null
  }
}

export function setSession(s: Session | null) {
  if (s) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(s))
    localStorage.setItem(TOKEN_KEY, s.token)
  } else {
    localStorage.removeItem(SESSION_KEY)
    localStorage.removeItem(TOKEN_KEY)
  }
  window.dispatchEvent(new Event(SESSION_EVENT))
}

/** Fired whenever the session is set or cleared (e.g. a rejected/expired token). */
export const SESSION_EVENT = 'jalsamata:session'
export function onSessionChange(cb: () => void): () => void {
  const h = () => cb()
  window.addEventListener(SESSION_EVENT, h)
  window.addEventListener('storage', h)
  return () => { window.removeEventListener(SESSION_EVENT, h); window.removeEventListener('storage', h) }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const headers = new Headers(init.headers)
  const s = getSession()
  if (s) headers.set('Authorization', `Bearer ${s.token}`)
  let body = init.body
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json')
    body = JSON.stringify(init.json)
  }
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 20000)
  try {
    const res = await fetch(`/api${path}`, { ...init, headers, body, signal: ctrl.signal })
    const text = await res.text()
    const data = text ? JSON.parse(text) : null
    if (!res.ok) {
      const msg = typeof data?.detail === 'string' ? data.detail : res.statusText
      if (res.status === 401 && s) setSession(null)
      throw new ApiError(res.status, msg)
    }
    return data as T
  } finally {
    clearTimeout(t)
  }
}

export async function login(username: string, password: string): Promise<Session> {
  const r = await api<{ access_token: string; role: Session['role']; valveman_id: number | null; username: string }>(
    '/auth/login',
    { method: 'POST', json: { username, password } },
  )
  const s: Session = { token: r.access_token, role: r.role, valveman_id: r.valveman_id, username: r.username }
  setSession(s)
  return s
}

export function wsUrl(path: string): string {
  const s = getSession()
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${location.host}/api${path}${s ? `?token=${encodeURIComponent(s.token)}` : ''}`
}

export async function waitForJob<T = Record<string, unknown>>(jobId: string, onProgress?: (e: Record<string, unknown>) => void): Promise<T> {
  // WebSocket progress with polling fallback
  return new Promise((resolve, reject) => {
    let done = false
    let ws: WebSocket | null = null
    try {
      ws = new WebSocket(wsUrl(`/ws/jobs/${jobId}`))
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data)
        if (m.type === 'progress' && onProgress) onProgress(m.entry)
      }
    } catch {
      ws = null
    }
    const poll = async () => {
      while (!done) {
        try {
          const j = await api<{ status: string; result: T; error: string | null }>(`/jobs/${jobId}`)
          if (j.status === 'done') { done = true; ws?.close(); resolve(j.result); return }
          if (j.status === 'failed') { done = true; ws?.close(); reject(new Error(j.error ?? 'job failed')); return }
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) { done = true; reject(e); return }
        }
        await new Promise((r) => setTimeout(r, 700))
      }
    }
    poll()
  })
}
