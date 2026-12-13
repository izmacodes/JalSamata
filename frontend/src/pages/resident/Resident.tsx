import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { BrandMark } from '../../components/Brand'
import { ApiError, api } from '../../lib/api'
import { fmtMin, uuid } from '../../lib/format'
import { LANGS, T, type Lang } from './i18n'

type Today = {
  street_code: string
  street_name: string
  zone: string
  window: { open_min: number; close_min: number; open: string; close: string } | null
  counts: { water_came: number; low_pressure: number; no_water: number; total: number }
  synthetic_network: boolean
  data_class?: string
}
type Category = 'water_came' | 'low_pressure' | 'no_water'
type Pending = { street_code: string; category: Category; tap_time_min: number | null; device_token: string }

const DEVICE_KEY = 'jalsamata.device'
const LANG_KEY = 'jalsamata.lang'
const QUEUE_KEY = 'jalsamata.pendingReports'

function deviceToken(): string {
  let t = localStorage.getItem(DEVICE_KEY)
  if (!t) {
    t = `dev-${uuid()}`
    localStorage.setItem(DEVICE_KEY, t)
  }
  return t
}

function detectLang(): Lang {
  const saved = localStorage.getItem(LANG_KEY) as Lang | null
  if (saved && saved in T) return saved
  const n = navigator.language.slice(0, 2)
  return (['hi', 'kn', 'ta'].includes(n) ? n : 'en') as Lang
}

const readQueue = (): Pending[] => {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]') } catch { return [] }
}
const writeQueue = (q: Pending[]) => localStorage.setItem(QUEUE_KEY, JSON.stringify(q))

async function flushQueue(): Promise<number> {
  const q = readQueue()
  const left: Pending[] = []
  let sent = 0
  for (const p of q) {
    try {
      await api('/reports', { method: 'POST', json: p, timeoutMs: 8000 })
      sent++
    } catch (e) {
      if (!(e instanceof ApiError) || e.status >= 500 || e.status === 429) left.push(p)
    }
  }
  writeQueue(left)
  return sent
}

const ICONS: Record<Category, ReactNode> = {
  water_came: (
    <svg viewBox="0 0 48 48" className="h-10 w-10" aria-hidden="true">
      <path d="M24 6c7 10 13 17 13 25a13 13 0 0 1-26 0c0-8 6-15 13-25z" fill="currentColor" />
      <path d="M18 31l4 4 8-9" stroke="#fff" strokeWidth="3.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  low_pressure: (
    <svg viewBox="0 0 48 48" className="h-10 w-10" aria-hidden="true">
      <path d="M24 10c5 7 9 12 9 18a9 9 0 0 1-18 0c0-6 4-11 9-18z" fill="currentColor" />
      <path d="M12 42h24" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  ),
  no_water: (
    <svg viewBox="0 0 48 48" className="h-10 w-10" aria-hidden="true">
      <path d="M24 6c7 10 13 17 13 25a13 13 0 0 1-26 0c0-8 6-15 13-25z" fill="none" stroke="currentColor" strokeWidth="3.4" />
      <path d="M10 40L38 10" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  ),
}

export default function Resident() {
  const { streetCode = '' } = useParams()
  const [lang, setLang] = useState<Lang>(detectLang)
  const [today, setToday] = useState<Today | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [step, setStep] = useState<'choose' | 'time' | 'done'>('choose')
  const [category, setCategory] = useState<Category | null>(null)
  const [result, setResult] = useState<'thanks' | 'already' | 'queued' | 'failed' | 'tooMany' | null>(null)
  const [busy, setBusy] = useState(false)
  const t = T[lang]

  useEffect(() => { localStorage.setItem(LANG_KEY, lang); document.documentElement.lang = lang }, [lang])

  const load = useCallback(async () => {
    try {
      setToday(await api<Today>(`/r/${encodeURIComponent(streetCode)}/today`, { timeoutMs: 10000 }))
      setError(null)
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? 'unknown' : 'offline')
    }
  }, [streetCode])

  useEffect(() => {
    load()
    flushQueue().then((n) => { if (n) load() })
    const on = () => flushQueue().then(() => load())
    window.addEventListener('online', on)
    return () => window.removeEventListener('online', on)
  }, [load])

  async function send(cat: Category, tap: number | null) {
    setBusy(true)
    const payload: Pending = { street_code: streetCode, category: cat, tap_time_min: tap, device_token: deviceToken() }
    try {
      const r = await api<{ duplicate: boolean; counts: Today['counts'] }>('/reports', { method: 'POST', json: payload, timeoutMs: 10000 })
      setResult(r.duplicate ? 'already' : 'thanks')
      setToday((d) => (d ? { ...d, counts: r.counts } : d))
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) setResult('tooMany')
      else if (e instanceof ApiError && e.status < 500) setResult('failed')
      else {
        writeQueue([...readQueue(), payload])
        setResult('queued')
      }
    } finally {
      setBusy(false)
      setStep('done')
    }
  }

  function choose(cat: Category) {
    setCategory(cat)
    // "no water" has no tap time: one tap and done. Others: optional time, then done.
    if (cat === 'no_water' || !today?.window) send(cat, null)
    else setStep('time')
  }

  const w = today?.window
  const timeChips = w
    ? Array.from({ length: Math.max(1, Math.min(4, Math.floor((w.close_min - w.open_min) / 30) + 1)) }, (_, i) => w.open_min + i * 30)
    : []

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col bg-white px-5 pb-8 pt-4">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <BrandMark size={26} />
          <span className="text-sm font-bold">Jal<span className="text-water-500">Samata</span></span>
        </div>
        <label className="sr-only" htmlFor="lang">Language</label>
        <select id="lang" value={lang} onChange={(e) => setLang(e.target.value as Lang)}
          className="rounded-lg border border-line bg-white px-2 py-1.5 text-sm font-medium">
          {LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
        </select>
      </header>

      {error === 'unknown' && <p className="mt-10 rounded-xl bg-dry-50 p-4 text-dry-700">{t.unknown}</p>}

      {error !== 'unknown' && (
        <>
          <section className="mt-6 rounded-2xl bg-water-50 p-5">
            <div className="text-sm font-medium text-ink-2">{t.title}</div>
            <div className="mt-0.5 text-lg font-bold">{today?.street_name ?? streetCode.toUpperCase()}</div>
            <div className="mt-4 text-xs font-semibold uppercase tracking-wider text-water-700">{t.expected}</div>
            {w ? (
              <div className="num text-4xl font-bold tracking-tight text-ink">{w.open}<span className="mx-1 text-ink-3">–</span>{w.close}</div>
            ) : (
              <div className="text-base font-medium text-ink-2">{today ? t.noSchedule : '…'}</div>
            )}
            {today && today.counts.total > 0 && (
              <div className="mt-3 text-sm text-ink-2">{t.neighbours(today.counts.total)}</div>
            )}
          </section>

          {step === 'choose' && (
            <section className="mt-6">
              <h1 className="text-xl font-bold leading-snug">{t.question}</h1>
              <div className="mt-4 grid gap-3">
                {([
                  ['water_came', t.came, 'bg-ok-500 text-white'],
                  ['low_pressure', t.low, 'bg-water-500 text-white'],
                  ['no_water', t.none, 'bg-white text-dry-700 border-2 border-dry-500'],
                ] as [Category, string, string][]).map(([c, label, cls]) => (
                  <button key={c} disabled={busy} onClick={() => choose(c)}
                    className={`flex min-h-[76px] items-center gap-4 rounded-2xl px-5 text-left text-xl font-bold shadow-sm active:scale-[0.99] ${cls}`}>
                    {ICONS[c]}{label}
                  </button>
                ))}
              </div>
            </section>
          )}

          {step === 'time' && category && (
            <section className="mt-6">
              <h1 className="text-xl font-bold">{t.tapTime}</h1>
              <div className="mt-4 grid grid-cols-2 gap-3">
                {timeChips.map((m) => (
                  <button key={m} disabled={busy} onClick={() => send(category, m)}
                    className="num min-h-[64px] rounded-2xl border-2 border-water-300 bg-white text-2xl font-bold text-ink active:bg-water-50">
                    {fmtMin(m)}
                  </button>
                ))}
              </div>
              <button disabled={busy} onClick={() => send(category, null)}
                className="mt-3 min-h-[56px] w-full rounded-2xl bg-ink text-lg font-semibold text-white">{t.skip}</button>
            </section>
          )}

          {step === 'done' && (
            <section className="mt-6 rounded-2xl border border-line p-5" role="status" aria-live="polite">
              <div className={`text-lg font-bold ${result === 'failed' || result === 'tooMany' ? 'text-dry-700' : 'text-ok-700'}`}>
                {result === 'thanks' && t.thanks}
                {result === 'already' && t.already}
                {result === 'queued' && t.queued}
                {result === 'failed' && t.failed}
                {result === 'tooMany' && t.tooMany}
              </div>
              {(result === 'failed' || result === 'tooMany') && (
                <button className="btn-ghost mt-4" onClick={() => setStep('choose')}>{t.retry}</button>
              )}
            </section>
          )}
        </>
      )}

      <footer className="mt-auto pt-8 text-center text-xs leading-relaxed text-ink-3">
        <p>{t.privacy}</p>
        {today?.synthetic_network && <p className="mt-1 font-semibold text-warn-700">{t.demo}</p>}
        {today?.data_class === 'real-geometry-inferred-network' && <p className="mt-1 font-semibold text-warn-700">{t.demoReal}</p>}
      </footer>
    </div>
  )
}
