import { Download, MapPin, RefreshCw, Search, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { downloadCsv, Pager, Table, useTable, type Col } from '../../components/table'
import { api } from '../../lib/api'
import { fmtMin, pct } from '../../lib/format'
import { useEngineer } from './context'
import { Empty, PageHeader } from './Shell'
import type { ReportsResp, ReportT } from './types'

const STATUS_STYLE: Record<ReportT['status'], string> = {
  accepted: 'bg-ok-50 text-ok-700', discounted: 'bg-warn-50 text-warn-700', rejected: 'bg-dry-50 text-dry-700', pending: 'bg-canvas text-ink-2',
}
const CAT: Record<ReportT['category'], { label: string; dot: string }> = {
  water_came: { label: 'Water came', dot: 'bg-ok-500' }, low_pressure: { label: 'Low pressure', dot: 'bg-water-500' }, no_water: { label: 'No water', dot: 'bg-dry-500' },
}

export function ReportsPage() {
  const { nid, state, lastEvent, setFocus, notify } = useEngineer()
  const nav = useNavigate()
  const [data, setData] = useState<ReportsResp | null>(null)
  const [loading, setLoading] = useState(false)
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('all')
  const [cat, setCat] = useState('all')
  const [zone, setZone] = useState('all')
  const [channel, setChannel] = useState('all')
  const [open, setOpen] = useState<ReportT | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try { setData(await api<ReportsResp>(`/reports?network_id=${nid}`)) } catch (e) { notify((e as Error).message, 'err') } finally { setLoading(false) }
  }, [nid, notify])
  useEffect(() => { load() }, [load])
  useEffect(() => { if (lastEvent && ['report', 'reports_injected', 'reset', 'calibration_done'].includes(lastEvent.type)) load() }, [lastEvent, load])

  const channels = useMemo(() => [...new Set((data?.reports ?? []).map((r) => r.channel))].sort(), [data])
  const rows = useMemo(() => (data?.reports ?? []).filter((r) =>
    (status === 'all' || r.status === status) && (cat === 'all' || r.category === cat) && (zone === 'all' || r.zone === zone) && (channel === 'all' || r.channel === channel) &&
    (!q.trim() || `${r.street_code} ${r.street_name} ${r.reasons.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase()))), [data, status, cat, zone, channel, q])

  const cols: Col<ReportT>[] = useMemo(() => [
    { key: 'id', label: '#', get: (r) => r.id, width: '56px', render: (r) => <span className="num text-ink-3">{r.id}</span> },
    { key: 'street', label: 'Street', get: (r) => r.street_name, render: (r) => <div><div className="font-semibold">{r.street_name}</div><div className="text-[11px] text-ink-3">{r.street_code.toUpperCase()} · zone {r.zone}</div></div> },
    { key: 'cat', label: 'Report', get: (r) => r.category, render: (r) => <span className="inline-flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${CAT[r.category].dot}`} />{CAT[r.category].label}</span> },
    { key: 'tap', label: 'Tap time', get: (r) => r.tap_time_min, render: (r) => <span className="num">{fmtMin(r.tap_time_min)}</span> },
    { key: 'channel', label: 'Channel', get: (r) => r.channel, render: (r) => <span>{r.channel}{r.synthetic && <span className="ml-1 rounded bg-warn-50 px-1 text-[10px] font-bold text-warn-700">SYNTH</span>}</span> },
    { key: 'status', label: 'Status', get: (r) => r.status, render: (r) => <span className={`chip ${STATUS_STYLE[r.status]}`}>{r.status}</span> },
    { key: 'weight', label: 'Weight', get: (r) => r.weight, align: 'right', render: (r) => r.weight.toFixed(2) },
    { key: 'trust', label: 'Trust', get: (r) => r.reporter_trust, align: 'right', render: (r) => pct(r.reporter_trust) },
  ], [])
  const t = useTable(rows, cols, { key: 'id', dir: 'desc' })

  const counts = useMemo(() => {
    const c = { accepted: 0, discounted: 0, rejected: 0, pending: 0 }
    for (const r of data?.reports ?? []) c[r.status] += 1
    return c
  }, [data])
  const filtered = status !== 'all' || cat !== 'all' || zone !== 'all' || channel !== 'all' || q.trim()

  function exportCsv() {
    downloadCsv(`jalsamata-reports-${state?.service_date ?? 'today'}-net${nid}.csv`,
      ['id', 'street_code', 'street_name', 'zone', 'category', 'tap_time', 'channel', 'status', 'weight', 'reporter_trust', 'reasons', 'synthetic', 'created_at'],
      t.all.map((r) => [r.id, r.street_code, r.street_name, r.zone, r.category, fmtMin(r.tap_time_min), r.channel, r.status, r.weight, r.reporter_trust, r.reasons.join('; '), r.synthetic ? 'yes' : 'no', r.created_at]))
  }

  return (
    <div className="p-4 lg:p-6">
      <PageHeader title="Resident reports" sub={<>Today’s reports ({state?.service_date}) for {state?.network.name ?? 'this network'}. The trust engine accepts, discounts or rejects each one; accepted reports feed calibration.</>}
        actions={<>
          <button className="btn-ghost" onClick={load} disabled={loading}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} />Refresh</button>
          <button className="btn-ghost" onClick={exportCsv} disabled={!t.total}><Download size={15} />Export CSV</button>
        </>} />

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {(['accepted', 'discounted', 'rejected', 'pending'] as const).map((s) => (
          <button key={s} onClick={() => setStatus(status === s ? 'all' : s)} aria-pressed={status === s}
            className={`panel px-4 py-3 text-left transition-shadow hover:shadow-md ${status === s ? 'ring-2 ring-water-500' : ''}`}>
            <div className="label">{s}</div>
            <div className="num mt-1 text-2xl font-extrabold">{counts[s]}</div>
          </button>
        ))}
      </div>

      <div className="panel">
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <div className="flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 focus-within:border-water-500">
            <Search size={14} className="text-ink-3" />
            <input aria-label="Search reports" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Street, code or reason" className="w-[200px] bg-transparent text-sm outline-none" />
          </div>
          <select aria-label="Category" value={cat} onChange={(e) => setCat(e.target.value)} className="input">
            <option value="all">All categories</option>{Object.entries(CAT).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
          <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className="input">
            <option value="all">All statuses</option>{Object.keys(STATUS_STYLE).map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
          <select aria-label="Zone" value={zone} onChange={(e) => setZone(e.target.value)} className="input">
            <option value="all">All zones</option>{state?.zones.map((z) => <option key={z.code} value={z.code}>Zone {z.code}</option>)}
          </select>
          <select aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)} className="input">
            <option value="all">All channels</option>{channels.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          {filtered && <button className="text-xs font-semibold text-water-700 hover:underline" onClick={() => { setQ(''); setStatus('all'); setCat('all'); setZone('all'); setChannel('all') }}>Clear filters</button>}
        </div>
        {data && !data.reports.length ? <Empty>No reports yet today. Residents report from their street page (QR / SMS link), IVR or WhatsApp. In demo mode you can inject synthetic reports from Overview → Reports.</Empty>
          : !t.total && data ? <Empty>No reports match these filters.</Empty>
          : <Table cols={cols} t={t} rowKey={(r) => r.id} onRow={setOpen} selected={open?.id} />}
        <Pager t={t} />
      </div>

      {open && (
        <div className="fixed inset-0 z-40 flex justify-end bg-navy-900/25" onClick={() => setOpen(null)}>
          <div role="dialog" aria-label={`Report ${open.id}`} className="h-full w-full max-w-md overflow-auto bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between">
              <div><div className="label">Report #{open.id}</div><h3 className="mt-0.5 text-lg font-extrabold">{open.street_name}</h3><div className="text-xs text-ink-3">{open.street_code.toUpperCase()} · zone {open.zone}</div></div>
              <button aria-label="Close" onClick={() => setOpen(null)} className="rounded-lg p-1 hover:bg-canvas"><X size={18} /></button>
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-2 text-sm">
              {[['Report', CAT[open.category].label], ['Status', open.status], ['Tap time', fmtMin(open.tap_time_min)], ['Channel', open.channel], ['Weight in calibration', open.weight.toFixed(2)], ['Reporter trust', pct(open.reporter_trust)], ['Received', new Date(open.created_at).toLocaleString()], ['Data', open.synthetic ? 'Synthetic (demo)' : 'Submitted']].map(([k, v]) => (
                <div key={k} className="rounded-lg bg-canvas px-3 py-2"><dt className="label">{k}</dt><dd className="mt-0.5 font-semibold">{v}</dd></div>
              ))}
            </dl>
            <div className="mt-4">
              <div className="label mb-1">Trust engine reasoning</div>
              {open.reasons.length ? <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-2">{open.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : <p className="text-sm text-ink-2">No rule triggered: consistent with the hydraulic model and neighbours.</p>}
              <p className="mt-2 text-[11px] text-ink-3">Rules are deterministic (physical possibility, tap-time vs supply window, quorum, outlier distance); reporter trust is a Beta(α, β) reputation estimate.</p>
            </div>
            <button className="btn-primary mt-5 w-full" onClick={() => { setFocus({ lon: open.lon, lat: open.lat, zone: open.zone, label: open.street_name }); nav('/engineer') }}><MapPin size={15} />Show on map</button>
          </div>
        </div>
      )}
    </div>
  )
}
