export const fmtMin = (m: number | null | undefined): string => {
  if (m === null || m === undefined || Number.isNaN(m)) return '—'
  const t = Math.round(m)
  const h = t >= 1440 ? 24 : Math.floor(t / 60) % 24
  return `${String(h).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

export const pct = (x: number | null | undefined, digits = 0): string =>
  x === null || x === undefined ? '—' : `${(x * 100).toFixed(digits)}%`

export const num = (x: number | null | undefined, digits = 3): string =>
  x === null || x === undefined ? '—' : x.toFixed(digits)

export const litres = (l: number | null | undefined): string => {
  if (l === null || l === undefined) return '—'
  if (l >= 1e6) return `${(l / 1e6).toFixed(2)} ML`
  if (l >= 1e3) return `${(l / 1e3).toFixed(1)} kL`
  return `${Math.round(l)} L`
}

export const metres = (m: number): string => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`)

// Satisfaction bands (status colours: always shown with a text label in legends)
export const BANDS = [
  { max: 0.1, label: 'Dry (<10%)', color: '#cf3a32' },
  { max: 0.6, label: 'Below lifeline (<60%)', color: '#e0a030' },
  { max: 0.85, label: 'Partial (60–85%)', color: '#5fa8e8' },
  { max: 1.01, label: 'Satisfied (≥85%)', color: '#23935e' },
]
export const bandColor = (s: number): string => (BANDS.find((b) => s < b.max) ?? BANDS[3]).color

export const turnsLabel = (t: number): string => {
  const whole = Math.floor(t)
  const frac = Math.round((t - whole) * 4)
  const f = ['', '¼', '½', '¾'][frac]
  return whole === 0 ? f || '0' : `${whole}${f}`
}

export const uuid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
      })
