import { CheckCircle2, Download, RefreshCw, Zap } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { downloadCsv, Pager, Table, useTable, type Col } from '../../components/table'
import { api } from '../../lib/api'
import { fmtMin, litres, num, pct, turnsLabel } from '../../lib/format'
import { useEngineer } from './context'
import { Empty, PageHeader } from './Shell'
import type { Metrics, ScheduleRow } from './types'

const STATUS: Record<string, string> = { active: 'bg-ok-50 text-ok-700', draft: 'bg-water-50 text-water-700', superseded: 'bg-canvas text-ink-3' }

export function SchedulesPage() {
  const { nid, state, lastEvent, notify, reloadState } = useEngineer()
  const [rows, setRows] = useState<ScheduleRow[] | null>(null)
  const [sel, setSel] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try { setRows(await api<ScheduleRow[]>(`/schedules?network_id=${nid}`)) } catch (e) { notify((e as Error).message, 'err') }
  }, [nid, notify])
  useEffect(() => { setSel(null); load() }, [load])
  useEffect(() => { if (lastEvent && ['schedule_activated', 'job_done', 'reset', 'disruption_replanned'].includes(lastEvent.type)) load() }, [lastEvent, load])

  const cols: Col<ScheduleRow>[] = useMemo(() => [
    { key: 'id', label: '#', get: (r) => r.id, width: '56px', render: (r) => <span className="num font-semibold">{r.id}</span> },
    { key: 'kind', label: 'Kind', get: (r) => r.kind, render: (r) => <div><div className="font-semibold capitalize">{r.kind}</div><div className="text-[11px] text-ink-3">{r.method}</div></div> },
    { key: 'status', label: 'Status', get: (r) => r.status, render: (r) => <span className={`chip ${STATUS[r.status] ?? 'bg-canvas text-ink-2'}`}>{r.status}</span> },
    { key: 'jain', label: 'J_w', get: (r) => r.metrics.jain_w, align: 'right', render: (r) => num(r.metrics.jain_w) },
    { key: 'mean', label: 'Mean S', get: (r) => r.metrics.mean_s, align: 'right', render: (r) => pct(r.metrics.mean_s, 1) },
    { key: 'minz', label: 'Min zone', get: (r) => r.metrics.min_zone_s, align: 'right', render: (r) => pct(r.metrics.min_zone_s, 1) },
    { key: 'dry', label: 'Dry', get: (r) => r.metrics.dry_nodes, align: 'right' },
    { key: 'by', label: 'Created', get: (r) => r.created_at, render: (r) => <span className="text-[12px] text-ink-2">{new Date(r.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {r.created_by}</span> },
  ], [])
  const t = useTable(rows ?? [], cols, { key: 'id', dir: 'desc' }, 10)
  const cur = rows?.find((r) => r.id === sel) ?? rows?.find((r) => r.status === 'active') ?? null
  const manual = rows?.find((r) => r.kind === 'manual') ?? null
  const valves = new Map((state?.valves ?? []).map((v) => [v.code, v]))
  const zoneName = (code: string) => state?.zones.find((z) => z.code === valves.get(code)?.zone)?.name ?? ''

  async function activate(id: number) {
    setBusy(true)
    try {
      const r = await api<{ routes: unknown[]; unassigned: string[] }>(`/schedules/${id}/activate`, { method: 'POST' })
      notify(`Schedule #${id} is live. Routes sent to ${r.routes.length} valvemen${r.unassigned.length ? ` · ${r.unassigned.length} events unassigned` : ''}`)
      await load(); await reloadState()
    } catch (e) { notify((e as Error).message, 'err') } finally { setBusy(false) }
  }

  function exportCsv(s: ScheduleRow) {
    downloadCsv(`jalsamata-schedule-${s.id}.csv`, ['valve', 'zone', 'zone_name', 'open', 'close', 'turns', 'full_turns'],
      s.windows.map((w) => [w.valve, valves.get(w.valve)?.zone, zoneName(w.valve), fmtMin(w.open_min), fmtMin(w.close_min), w.turns, valves.get(w.valve)?.full_turns]))
  }

  const lines: [string, (m: Metrics) => string][] = [['Weighted Jain J_w', (m) => num(m.jain_w)], ['Mean satisfaction', (m) => pct(m.mean_s, 1)], ['Min zone satisfaction', (m) => pct(m.min_zone_s, 1)], ['Min street satisfaction', (m) => pct(m.min_s, 1)], ['Dry streets', (m) => String(m.dry_nodes)], ['Delivered', (m) => litres(m.delivered_l)], ['Deficit', (m) => litres(m.deficit_l)]]

  return (
    <div className="p-4 lg:p-6">
      <PageHeader title="Schedules" sub={<>Every schedule created today ({state?.service_date}): the manual baseline, optimized drafts and re-plans. Activating one freezes completed events and sends new routes to valvemen.</>}
        actions={<button className="btn-ghost" onClick={load}><RefreshCw size={15} />Refresh</button>} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="panel min-w-0 self-start">
          {rows && !rows.length ? <Empty>No schedules today.</Empty> : <Table cols={cols} t={t} rowKey={(r) => r.id} onRow={(r) => setSel(r.id)} selected={cur?.id} />}
          <Pager t={t} />
        </div>
        {cur && (
          <div className="panel p-4">
            <div className="flex items-start justify-between gap-2">
              <div><div className="label">Schedule #{cur.id} · {cur.method}</div><h3 className="mt-0.5 text-lg font-extrabold capitalize">{cur.kind} schedule</h3></div>
              <span className={`chip ${STATUS[cur.status] ?? ''}`}>{cur.status}</span>
            </div>
            <table className="num mt-3 w-full text-[13px]">
              <thead><tr className="text-left text-[11px] uppercase tracking-wider text-ink-3"><th className="py-1 font-semibold">Metric (simulated)</th><th className="py-1 text-right font-semibold">Manual</th><th className="py-1 text-right font-semibold">#{cur.id}</th></tr></thead>
              <tbody>{lines.map(([l, f]) => <tr key={l} className="border-t border-line"><td className="py-1.5 text-ink-2">{l}</td><td className="py-1.5 text-right text-ink-3">{manual ? f(manual.metrics) : '—'}</td><td className="py-1.5 text-right font-bold">{f(cur.metrics)}</td></tr>)}</tbody>
            </table>
            <div className="label mb-1 mt-4">Valve windows</div>
            <div className="max-h-[300px] overflow-auto rounded-lg border border-line">
              <table className="num w-full text-[12.5px]">
                <thead className="sticky top-0 bg-canvas"><tr className="text-left text-[11px] text-ink-3"><th className="px-2 py-1">Valve</th><th className="px-2 py-1">Zone</th><th className="px-2 py-1">Open</th><th className="px-2 py-1">Close</th><th className="px-2 py-1 text-right">Turns</th></tr></thead>
                <tbody>{[...cur.windows].sort((a, b) => a.open_min - b.open_min).map((w) => (
                  <tr key={w.valve} className="border-t border-line"><td className="px-2 py-1 font-semibold">{w.valve.replace('V_', 'V-')}</td><td className="max-w-[140px] truncate px-2 py-1 text-ink-2" title={zoneName(w.valve)}>{valves.get(w.valve)?.zone} · {zoneName(w.valve)}</td><td className="px-2 py-1">{fmtMin(w.open_min)}</td><td className="px-2 py-1">{fmtMin(w.close_min)}</td><td className="px-2 py-1 text-right">{turnsLabel(w.turns)}/{valves.get(w.valve)?.full_turns}</td></tr>
                ))}</tbody>
              </table>
            </div>
            <div className="mt-4 flex gap-2">
              {cur.status === 'draft' && <button className="btn-primary flex-1" disabled={busy} onClick={() => activate(cur.id)}><Zap size={15} />Activate & send routes</button>}
              {cur.status === 'active' && <span className="flex flex-1 items-center gap-1.5 text-sm font-semibold text-ok-700"><CheckCircle2 size={16} />Live plan</span>}
              <button className="btn-ghost" onClick={() => exportCsv(cur)}><Download size={15} />CSV</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
