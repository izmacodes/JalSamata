import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

export type Col<T> = { key: string; label: string; get: (r: T) => string | number | null; render?: (r: T) => ReactNode; align?: 'right'; width?: string }

/** Client-side sorting + pagination over an already-filtered row list. */
export function useTable<T>(rows: T[], cols: Col<T>[], initial: { key: string; dir: 'asc' | 'desc' }, pageSize = 15) {
  const [sort, setSort] = useState(initial)
  const [page, setPage] = useState(0)
  const sorted = useMemo(() => {
    const c = cols.find((x) => x.key === sort.key)
    if (!c) return rows
    const k = sort.dir === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      const x = c.get(a), y = c.get(b)
      if (x === y) return 0
      if (x === null) return 1
      if (y === null) return -1
      return (x < y ? -1 : 1) * k
    })
  }, [rows, cols, sort])
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize))
  useEffect(() => { if (page >= pages) setPage(0) }, [page, pages])
  const toggle = (key: string) => setSort((s) => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }))
  return { rows: sorted.slice(page * pageSize, page * pageSize + pageSize), all: sorted, sort, toggle, page, pages, setPage, total: sorted.length, pageSize }
}

export function Table<T>({ cols, t, rowKey, onRow, selected }: {
  cols: Col<T>[]; t: ReturnType<typeof useTable<T>>; rowKey: (r: T) => string | number; onRow?: (r: T) => void; selected?: string | number | null
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[13px]">
        <thead>
          <tr className="border-b border-line text-[11px] uppercase tracking-wider text-ink-3">
            {cols.map((c) => (
              <th key={c.key} style={{ width: c.width }} className={`px-3 py-2 font-semibold ${c.align === 'right' ? 'text-right' : ''}`} aria-sort={t.sort.key === c.key ? (t.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button onClick={() => t.toggle(c.key)} className={`inline-flex items-center gap-1 hover:text-ink ${t.sort.key === c.key ? 'text-ink' : ''}`}>
                  {c.label}
                  {t.sort.key === c.key ? (t.sort.dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />) : <ArrowUpDown size={11} className="opacity-40" />}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {t.rows.map((r) => {
            const k = rowKey(r)
            return (
              <tr key={k} onClick={onRow ? () => onRow(r) : undefined} tabIndex={onRow ? 0 : undefined}
                onKeyDown={onRow ? (e) => { if (e.key === 'Enter') onRow(r) } : undefined}
                className={`border-b border-line/70 last:border-0 ${onRow ? 'cursor-pointer hover:bg-canvas' : ''} ${selected === k ? 'bg-water-50' : ''}`}>
                {cols.map((c) => <td key={c.key} className={`px-3 py-2 align-top ${c.align === 'right' ? 'num text-right' : ''}`}>{c.render ? c.render(r) : c.get(r) ?? '—'}</td>)}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function Pager({ t }: { t: { page: number; pages: number; setPage: (p: number) => void; total: number; pageSize: number } }) {
  if (!t.total) return null
  const from = t.page * t.pageSize + 1, to = Math.min(t.total, (t.page + 1) * t.pageSize)
  return (
    <div className="flex items-center justify-between border-t border-line px-3 py-2 text-xs text-ink-3">
      <span className="num">{from}–{to} of {t.total}</span>
      <div className="flex items-center gap-1">
        <button aria-label="Previous page" disabled={t.page === 0} onClick={() => t.setPage(t.page - 1)} className="rounded-md p-1 hover:bg-canvas disabled:opacity-30"><ChevronLeft size={16} /></button>
        <span className="num px-1">page {t.page + 1} / {t.pages}</span>
        <button aria-label="Next page" disabled={t.page >= t.pages - 1} onClick={() => t.setPage(t.page + 1)} className="rounded-md p-1 hover:bg-canvas disabled:opacity-30"><ChevronRight size={16} /></button>
      </div>
    </div>
  )
}

/** Build a CSV in the browser and trigger a download (no server round trip needed). */
export function downloadCsv(filename: string, header: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const csv = [header, ...rows].map((r) => r.map(esc).join(',')).join('\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url; a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function Segmented<V extends string>({ value, options, onChange, label }: { value: V; options: { v: V; label: string }[]; onChange: (v: V) => void; label: string }) {
  return (
    <div className="flex rounded-lg bg-canvas p-0.5 text-xs font-semibold" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.v} role="radio" aria-checked={value === o.v} onClick={() => onChange(o.v)} className={`rounded-md px-2.5 py-1 ${value === o.v ? 'bg-white text-ink shadow-sm' : 'text-ink-2 hover:text-ink'}`}>{o.label}</button>
      ))}
    </div>
  )
}
