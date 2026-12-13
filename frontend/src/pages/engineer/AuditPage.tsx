import { Download, RefreshCw, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { downloadCsv, Pager, Table, useTable, type Col } from '../../components/table'
import { api } from '../../lib/api'
import { useEngineer } from './context'
import { Empty, PageHeader } from './Shell'

type Row = { ts: string; actor: string; action: string; detail: Record<string, unknown> | null }

/** Administration: the tamper-evident trail of who did what (logins, activations, decisions, demo actions). */
export function AuditPage() {
  const { lastEvent, notify } = useEngineer()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [q, setQ] = useState('')
  const [actor, setActor] = useState('all')
  const [group, setGroup] = useState('all')
  const load = useCallback(async () => {
    try { setRows(await api<Row[]>('/audit?limit=500')) } catch (e) { notify((e as Error).message, 'err') }
  }, [notify])
  useEffect(() => { load() }, [load])
  useEffect(() => { if (lastEvent) load() }, [lastEvent, load])
  const actors = useMemo(() => [...new Set((rows ?? []).map((r) => r.actor))].sort(), [rows])
  const groups = useMemo(() => [...new Set((rows ?? []).map((r) => r.action.split('.')[0]))].sort(), [rows])
  const filtered = useMemo(() => (rows ?? []).filter((r) => (actor === 'all' || r.actor === actor) && (group === 'all' || r.action.startsWith(group + '.')) &&
    (!q.trim() || `${r.action} ${r.actor} ${JSON.stringify(r.detail ?? {})}`.toLowerCase().includes(q.trim().toLowerCase()))), [rows, actor, group, q])
  const cols: Col<Row>[] = useMemo(() => [
    { key: 'ts', label: 'Time', get: (r) => r.ts, width: '170px', render: (r) => <span className="num text-ink-2">{new Date(r.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span> },
    { key: 'actor', label: 'Actor', get: (r) => r.actor, render: (r) => <span className="font-semibold">{r.actor}</span> },
    { key: 'action', label: 'Action', get: (r) => r.action, render: (r) => <code className="rounded bg-canvas px-1.5 py-0.5 text-[12px]">{r.action}</code> },
    { key: 'detail', label: 'Detail', get: (r) => JSON.stringify(r.detail ?? {}), render: (r) => <span className="line-clamp-2 break-all font-mono text-[11.5px] text-ink-2">{Object.entries(r.detail ?? {}).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join('  ') || '—'}</span> },
  ], [])
  const t = useTable(filtered, cols, { key: 'ts', dir: 'desc' }, 20)
  return (
    <div className="p-4 lg:p-6">
      <PageHeader title="Audit log" sub="Every login, import, optimization, activation, field operation, calibration, disruption, tanker decision and demo action is recorded with its actor. The latest 500 entries are shown."
        actions={<>
          <button className="btn-ghost" onClick={load}><RefreshCw size={15} />Refresh</button>
          <button className="btn-ghost" disabled={!filtered.length} onClick={() => downloadCsv('jalsamata-audit.csv', ['ts', 'actor', 'action', 'detail'], t.all.map((r) => [r.ts, r.actor, r.action, JSON.stringify(r.detail ?? {})]))}><Download size={15} />Export CSV</button>
        </>} />
      <div className="panel">
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <div className="flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 focus-within:border-water-500">
            <Search size={14} className="text-ink-3" />
            <input aria-label="Search audit log" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Action, actor or detail" className="w-[220px] bg-transparent text-sm outline-none" />
          </div>
          <select aria-label="Actor" value={actor} onChange={(e) => setActor(e.target.value)} className="input"><option value="all">All actors</option>{actors.map((a) => <option key={a}>{a}</option>)}</select>
          <select aria-label="Action type" value={group} onChange={(e) => setGroup(e.target.value)} className="input"><option value="all">All actions</option>{groups.map((g) => <option key={g}>{g}</option>)}</select>
          <span className="ml-auto text-xs text-ink-3">{filtered.length} entries</span>
        </div>
        {rows && !filtered.length ? <Empty>No entries match.</Empty> : <Table cols={cols} t={t} rowKey={(r) => `${r.ts}-${r.action}-${r.actor}-${JSON.stringify(r.detail)}`} />}
        <Pager t={t} />
      </div>
    </div>
  )
}
