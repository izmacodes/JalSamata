import { useEffect, useState } from 'react'
import { api, waitForJob } from '../../lib/api'
import { fmtMin, litres, metres, num, pct, turnsLabel } from '../../lib/format'
import { OptProgress } from './charts'
import type { Metrics, ReportsResp, ScheduleRow, State, TankerT, VmRoute } from './types'

type Notify = (msg: string, kind?: 'ok' | 'err') => void

const Delta = ({ a, b, digits = 3, percent = false }: { a?: number; b?: number; digits?: number; percent?: boolean }) => {
  if (a === undefined || b === undefined) return null
  const d = b - a
  if (Math.abs(d) < 1e-9) return <span className="text-ink-3">±0</span>
  return <span className={d > 0 ? 'text-ok-700' : 'text-dry-700'}>{d > 0 ? '▲' : '▼'} {percent ? pct(Math.abs(d), 1) : Math.abs(d).toFixed(digits)}</span>
}

function MetricTable({ rows }: { rows: { label: string; a?: Metrics; b?: Metrics }[] }) {
  const lines: [string, (m: Metrics) => string, keyof Metrics, boolean][] = [
    ['Jain J_w', (m) => num(m.jain_w), 'jain_w', false],
    ['Mean S', (m) => pct(m.mean_s, 1), 'mean_s', true],
    ['Min zone S', (m) => pct(m.min_zone_s, 1), 'min_zone_s', true],
    ['Min node S', (m) => pct(m.min_s, 1), 'min_s', true],
    ['Dry nodes', (m) => String(m.dry_nodes), 'dry_nodes', false],
  ]
  return (
    <table className="w-full text-xs num">
      <thead><tr className="text-left text-ink-3"><th className="py-1 font-semibold" />{rows.map((r) => <th key={r.label} className="py-1 text-right font-semibold">{r.label}</th>)}</tr></thead>
      <tbody>
        {lines.map(([l, f]) => (
          <tr key={l} className="border-t border-line"><td className="py-1 text-ink-2">{l}</td>{rows.map((r) => <td key={r.label} className="py-1 text-right font-semibold">{r.b ? f(r.b) : '—'}</td>)}</tr>
        ))}
      </tbody>
    </table>
  )
}

// ------------------------------------------------------------------ plan / optimize
export function PlanPanel({ state, reload, notify }: { state: State; reload: () => void; notify: Notify }) {
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState<{ sims: number; objective: number; jain_w: number; min_s: number; label?: string }[]>([])
  const [draft, setDraft] = useState<{ schedule_id: number; metrics: Metrics; baseline_metrics?: Metrics; elapsed_s?: number; n_simulations?: number; converged?: boolean; cached?: boolean } | null>(null)
  const [schedules, setSchedules] = useState<ScheduleRow[]>([])
  const [method, setMethod] = useState<'heuristic' | 'bayesian'>('heuristic')
  const nid = state.network.id

  const loadSchedules = () => api<ScheduleRow[]>(`/schedules?network_id=${nid}`).then(setSchedules).catch(() => {})
  useEffect(() => { loadSchedules() }, [state.active?.schedule_id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function optimize() {
    setBusy(true); setHistory([]); setDraft(null)
    try {
      const { job_id } = await api<{ job_id: string }>('/schedules/optimize', { method: 'POST', json: { network_id: nid, method } })
      const r = await waitForJob<NonNullable<typeof draft>>(job_id, (e) => setHistory((h) => [...h, e as never]))
      setDraft(r)
      notify(`Optimized in ${r.elapsed_s}s (${r.n_simulations} EPANET simulations)`)
      loadSchedules()
    } catch (e) { notify(String((e as Error).message), 'err') } finally { setBusy(false) }
  }
  async function cached() {
    try {
      const r = await api<{ schedule_id: number; metrics: Metrics }>(`/demo/cached-optimized?network_id=${nid}`, { method: 'POST' })
      setDraft({ ...r, cached: true }); loadSchedules(); notify('Loaded cached optimized schedule (fallback)')
    } catch (e) { notify(String((e as Error).message), 'err') }
  }
  async function activate(id: number) {
    setBusy(true)
    try {
      const r = await api<{ routes: { valveman_id: number; version: number; changes: unknown[] }[]; unassigned: string[] }>(`/schedules/${id}/activate`, { method: 'POST' })
      notify(`Schedule #${id} is live. Routes sent to ${r.routes.length} valvemen${r.unassigned.length ? ` — ${r.unassigned.length} events could not be routed` : ''}.`, r.unassigned.length ? 'err' : 'ok')
      setDraft(null); reload(); loadSchedules()
    } catch (e) { notify(String((e as Error).message), 'err') } finally { setBusy(false) }
  }

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center gap-2">
          <button className="btn-water" disabled={busy} onClick={optimize}>{busy ? 'Optimizing…' : 'Optimize schedule'}</button>
          {state.demo_mode && <button className="btn-ghost" disabled={busy} onClick={cached} title="Pre-computed result for live demos">Use cached</button>}
        </div>
        <label className="mt-2 flex items-center gap-2 text-xs">
          <span className="label">Method</span>
          <select value={method} onChange={(e) => setMethod(e.target.value as 'heuristic' | 'bayesian')} className="rounded-md border border-line px-2 py-1">
            <option value="heuristic">Physics heuristic + local search (default)</option>
            <option value="bayesian">Bayesian optimization (benchmark, opt-in)</option>
          </select>
        </label>
        {method === 'bayesian' && <p className="mt-1 text-[11px] text-warn-700">Benchmark method. Scored higher than the heuristic on the synthetic demo ward at equal budget; not validated on real networks. Not available while disruptions are active.</p>}
        <p className="mt-2 text-xs leading-relaxed text-ink-2">Default: physics heuristic + local search (±5 min shifts, ±5 min durations, ±¼ turn) over EPANET 2.2 pressure-dependent simulations, using current calibrated demand multipliers and active disruptions. Route feasibility checked for every candidate.</p>
      </div>
      {(busy || history.length > 0) && (
        <div className="rounded-lg border border-line p-2">
          <div className="label mb-1">Objective F(x) = J_w·S̄_w − μ·max(0, τ − min S) vs. simulations run</div>
          <OptProgress history={history} />
          {history.length > 0 && <div className="num text-[11px] text-ink-2">Last: {history[history.length - 1].label} · J_w {num(history[history.length - 1].jain_w)} · min S {pct(history[history.length - 1].min_s)}</div>}
        </div>
      )}
      {draft && (
        <div className="rounded-lg border-2 border-water-300 bg-water-50 p-3">
          <div className="flex items-center justify-between">
            <div className="text-sm font-bold">Draft schedule #{draft.schedule_id}{draft.cached ? ' (cached)' : ''}</div>
            {draft.converged !== undefined && <span className="chip bg-white text-ink-2">{draft.converged ? 'local optimum' : 'budget reached'}</span>}
          </div>
          <div className="mt-2"><MetricTable rows={[{ label: 'Live now', b: state.active?.metrics }, { label: 'Draft', b: draft.metrics }]} /></div>
          <button className="btn-primary mt-3 w-full" disabled={busy} onClick={() => activate(draft.schedule_id)}>Activate & send routes to valvemen</button>
          <p className="mt-1.5 text-[11px] text-ink-3">Valvemen operate valves manually. JalSamata does not actuate any valve.</p>
        </div>
      )}
      <div>
        <div className="label mb-1">Today's schedules</div>
        <ul className="divide-y divide-line rounded-lg border border-line text-xs">
          {schedules.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-2 px-2.5 py-2">
              <div>
                <div className="font-semibold">#{s.id} · {s.kind} <span className={`chip ml-1 ${s.status === 'active' ? 'bg-ok-50 text-ok-700' : 'bg-canvas text-ink-3'}`}>{s.status}</span></div>
                <div className="num text-ink-3">J_w {num(s.metrics?.jain_w)} · min zone {pct(s.metrics?.min_zone_s)} · {s.method}</div>
              </div>
              {s.status === 'draft' && <button className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={() => activate(s.id)}>Activate</button>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ reports
const CAT = { water_came: ['Water came', 'bg-ok-50 text-ok-700'], low_pressure: ['Low pressure', 'bg-water-100 text-water-700'], no_water: ['No water', 'bg-dry-50 text-dry-700'] } as const
const ST = { accepted: 'text-ok-700', discounted: 'text-warn-700', rejected: 'text-dry-700', pending: 'text-ink-3' } as const

export function ReportsPanel({ state, reports, reload, notify }: { state: State; reports: ReportsResp | null; reload: () => void; notify: Notify }) {
  const [noise, setNoise] = useState(0.1)
  const [busy, setBusy] = useState(false)
  async function inject() {
    setBusy(true)
    try {
      const r = await api<{ added: number; noisy_reports: number }>('/demo/inject-reports', { method: 'POST', json: { network_id: state.network.id, noise } })
      notify(`Injected ${r.added} synthetic reports (${r.noisy_reports} from unreliable devices)`)
      reload()
    } catch (e) { notify(String((e as Error).message), 'err') } finally { setBusy(false) }
  }
  const z = reports?.by_zone ?? {}
  return (
    <div className="space-y-3">
      {state.demo_mode && (
        <div className="rounded-lg border border-dashed border-[#e4c98f] bg-warn-50 p-2.5">
          <div className="text-xs font-semibold text-warn-700">Demo: inject synthetic resident reports</div>
          <div className="mt-1.5 flex items-center gap-2 text-xs">
            <label htmlFor="noise" className="text-ink-2">Unreliable reporters</label>
            <input id="noise" type="range" min={0} max={0.3} step={0.1} value={noise} onChange={(e) => setNoise(Number(e.target.value))} className="flex-1" />
            <span className="num w-9 font-semibold">{pct(noise)}</span>
            <button className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={inject}>Inject</button>
          </div>
          <p className="mt-1 text-[11px] text-ink-3">Generated from a hidden “true” demand scenario. Labelled synthetic everywhere.</p>
        </div>
      )}
      <table className="num w-full text-xs">
        <thead><tr className="text-left text-ink-3"><th className="font-semibold">Zone</th><th className="text-right font-semibold">Reports</th><th className="text-right font-semibold">Accepted</th><th className="text-right font-semibold">Discounted</th><th className="text-right font-semibold">Rejected</th></tr></thead>
        <tbody>
          {state.zones.map((zz) => (
            <tr key={zz.code} className="border-t border-line"><td className="py-1 font-semibold">{zz.code}</td><td className="text-right">{z[zz.code]?.total ?? 0}</td><td className="text-right text-ok-700">{z[zz.code]?.accepted ?? 0}</td><td className="text-right text-warn-700">{z[zz.code]?.discounted ?? 0}</td><td className="text-right text-dry-700">{z[zz.code]?.rejected ?? 0}</td></tr>
          ))}
        </tbody>
      </table>
      <div>
        <div className="label mb-1">Incoming ({reports?.total ?? 0})</div>
        <ul className="max-h-[340px] divide-y divide-line overflow-auto rounded-lg border border-line text-xs">
          {(reports?.reports ?? []).slice(0, 120).map((r) => (
            <li key={r.id} className="px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className={`chip ${CAT[r.category][1]}`}>{CAT[r.category][0]}</span>
                <span className="flex-1 truncate font-medium">{r.street_name}</span>
                <span className={`font-semibold ${ST[r.status]}`}>{r.status}</span>
              </div>
              <div className="num mt-0.5 flex gap-3 text-[11px] text-ink-3">
                <span>{r.channel}{r.synthetic ? ' · synthetic' : ''}</span><span>weight {r.weight.toFixed(2)}</span><span>trust {pct(r.reporter_trust)}</span>{r.tap_time_min !== null && <span>tap {fmtMin(r.tap_time_min)}</span>}
              </div>
              {r.reasons.length > 0 && <div className="text-[11px] text-warn-700">{r.reasons.join(' · ')}</div>}
            </li>
          ))}
          {!reports?.total && <li className="p-3 text-ink-3">No reports yet today. Residents report via /r/&lt;street&gt; links, IVR or WhatsApp.</li>}
        </ul>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ calibration
type CalRun = { id: number; status: string; n_reports: number; prior: Record<string, number>; posterior: Record<string, number>; result: { observed_zones?: string[]; observations?: Record<string, { value: number; n_eff: number; n_reports: number }>; predicted_prior?: Record<string, number>; posterior_sd?: Record<string, number>; reason?: string; elapsed_s?: number; clipped_innovations?: number }; created_at: string }

export function CalibrationPanel({ state, reload, notify }: { state: State; reload: () => void; notify: Notify }) {
  const [runs, setRuns] = useState<CalRun[]>([])
  const [busy, setBusy] = useState(false)
  const [prog, setProg] = useState('')
  const load = () => api<CalRun[]>(`/calibration/runs?network_id=${state.network.id}`).then(setRuns).catch(() => {})
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  async function run() {
    setBusy(true)
    try {
      const { job_id } = await api<{ job_id: string }>('/calibration/run', { method: 'POST', json: { network_id: state.network.id } })
      const r = await waitForJob<{ status: string; reason?: string }>(job_id, (e) => setProg(`ensemble member ${e.member}/${e.of}`))
      notify(r.status === 'ok' ? 'Calibration applied to zone demand multipliers' : `Calibration skipped: ${r.reason}`, r.status === 'ok' ? 'ok' : 'err')
      load(); reload()
    } catch (e) { notify(String((e as Error).message), 'err') } finally { setBusy(false); setProg('') }
  }
  const last = runs[0]
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button className="btn-water" disabled={busy} onClick={run}>{busy ? 'Calibrating…' : 'Run calibration'}</button>
        <span className="text-xs text-ink-3">{prog}</span>
      </div>
      <p className="text-xs leading-relaxed text-ink-2">Ensemble Kalman Filter (40 members, inflation 1.05, innovation clip 1.5σ, localisation, ±0.2 max step) estimates each zone’s demand multiplier from trust-weighted reports. Zones need an effective sample size ≥ 3. Pipe-roughness calibration is out of scope for the live MVP.</p>
      <table className="num w-full text-xs">
        <thead><tr className="text-left text-ink-3"><th className="font-semibold">Zone</th><th className="text-right font-semibold">Reports ȳ</th><th className="text-right font-semibold">Model S</th><th className="text-right font-semibold">n_eff</th><th className="text-right font-semibold">Multiplier</th></tr></thead>
        <tbody>
          {state.zones.map((z) => {
            const o = last?.result.observations?.[z.code]
            const pr = last?.prior[z.code], po = last?.posterior[z.code]
            return (
              <tr key={z.code} className="border-t border-line">
                <td className="py-1 font-semibold">{z.code}</td>
                <td className="text-right">{o ? pct(o.value) : '—'}</td>
                <td className="text-right">{last?.result.predicted_prior?.[z.code] !== undefined ? pct(last.result.predicted_prior[z.code]) : '—'}</td>
                <td className="text-right">{o ? o.n_eff.toFixed(1) : '—'}</td>
                <td className="text-right font-semibold">{pr !== undefined && po !== undefined && last?.status === 'ok' ? <>{pr.toFixed(2)} → {po.toFixed(2)} <Delta a={pr} b={po} digits={2} /></> : z.multiplier.toFixed(2)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {last && <div className="text-[11px] text-ink-3">Last run #{last.id}: {last.status}{last.result.reason ? ` — ${last.result.reason}` : ''} · {last.n_reports} reports{last.result.elapsed_s ? ` · ${last.result.elapsed_s}s` : ''}{last.result.clipped_innovations !== undefined ? ` · ${last.result.clipped_innovations} clipped innovations` : ''}</div>}
      <p className="rounded-lg bg-canvas p-2 text-[11px] text-ink-2">Multiplier &gt; 1: the zone draws more than its registered population implies (e.g. unregistered connections). Re-optimize after calibrating so the next schedule uses the updated demand model.</p>
    </div>
  )
}

// ------------------------------------------------------------------ disruption
type DisrResult = { metrics_before_disruption: Metrics; metrics_disrupted_unchanged_plan: Metrics; metrics_replanned: Metrics; changed_windows: { valve: string; before: { open_min: number; close_min: number; turns: number }; after: { open_min: number; close_min: number; turns: number } }[]; tankers: unknown[]; elapsed_s: number; locked_events: string[]; routes: { valveman_id: number; version: number; changes: unknown[] }[] }

export function DisruptionPanel({ state, reload, notify }: { state: State; reload: () => void; notify: Notify }) {
  const trunk = state.pipes.filter((p) => p.type === 'Pipe' && p.id.startsWith('PT_'))
  const [kind, setKind] = useState<'burst' | 'power_cut' | 'source_shortfall'>('burst')
  const [pipe, setPipe] = useState(trunk[3]?.id ?? '')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [factor, setFactor] = useState(0.6)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<DisrResult | null>(null)
  const toMin = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m }
  async function submit() {
    setBusy(true); setRes(null)
    try {
      const body: Record<string, unknown> = { network_id: state.network.id, kind }
      if (start) body.start_min = toMin(start)
      if (end) body.end_min = toMin(end)
      if (kind === 'burst') body.pipe = pipe
      if (kind === 'source_shortfall') body.factor = factor
      const { job_id } = await api<{ job_id: string }>('/disruptions', { method: 'POST', json: body })
      const r = await waitForJob<DisrResult>(job_id)
      setRes(r); notify(`Re-planned in ${r.elapsed_s}s. Valvemen notified.`); reload()
    } catch (e) { notify(String((e as Error).message), 'err') } finally { setBusy(false) }
  }
  return (
    <div className="space-y-3 text-sm">
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-canvas p-1 text-xs font-semibold">
        {([['burst', 'Pipe burst'], ['power_cut', 'Power cut'], ['source_shortfall', 'Source shortfall']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setKind(k)} className={`rounded-md py-1.5 ${kind === k ? 'bg-white shadow-sm' : 'text-ink-2'}`}>{l}</button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs">
        {kind === 'burst' && (
          <label className="col-span-2"><span className="label">Burst pipe (isolated for repair)</span>
            <select value={pipe} onChange={(e) => setPipe(e.target.value)} className="mt-1 w-full rounded-md border border-line px-2 py-1.5">
              {trunk.map((p) => <option key={p.id} value={p.id}>{p.id} — trunk {p.diameter_mm} mm ({p.from}→{p.to})</option>)}
            </select></label>
        )}
        <label><span className="label">Starts at</span><input type="time" value={start} onChange={(e) => setStart(e.target.value)} className="mt-1 w-full rounded-md border border-line px-2 py-1" placeholder={fmtMin(state.now_min)} /><span className="text-[10px] text-ink-3">blank = now ({fmtMin(state.now_min)})</span></label>
        <label><span className="label">Ends at</span><input type="time" value={end} onChange={(e) => setEnd(e.target.value)} className="mt-1 w-full rounded-md border border-line px-2 py-1" /><span className="text-[10px] text-ink-3">blank = rest of day</span></label>
        {kind === 'source_shortfall' && (
          <label className="col-span-2"><span className="label">Remaining source capacity: {pct(factor)}</span>
            <input type="range" min={0.2} max={0.9} step={0.05} value={factor} onChange={(e) => setFactor(Number(e.target.value))} className="w-full" /></label>
        )}
      </div>
      <button className="btn-primary w-full" disabled={busy} onClick={submit}>{busy ? 'Re-planning remaining schedule…' : 'Inject disruption & re-plan'}</button>
      <p className="text-[11px] text-ink-3">Completed and past valve events are frozen. Only remaining events are re-optimized; routes are re-solved and affected valvemen are notified.</p>
      {res && (
        <div className="space-y-2 rounded-lg border border-line p-2.5">
          <MetricTable rows={[{ label: 'Before', b: res.metrics_before_disruption }, { label: 'Disrupted, old plan', b: res.metrics_disrupted_unchanged_plan }, { label: 'Re-planned', b: res.metrics_replanned }]} />
          <div className="label">Changed windows ({res.changed_windows.length}) · {res.locked_events.length} events frozen</div>
          <ul className="num text-[11px] text-ink-2">
            {res.changed_windows.map((c) => <li key={c.valve}><b>{c.valve}</b>: {fmtMin(c.before.open_min)}–{fmtMin(c.before.close_min)} ({turnsLabel(c.before.turns)}t) → {fmtMin(c.after.open_min)}–{fmtMin(c.after.close_min)} ({turnsLabel(c.after.turns)}t)</li>)}
          </ul>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ tankers
export function TankerPanel({ tankers, preview, reload, notify }: { tankers: TankerT[]; preview: { zone: string; zone_name: string; deficit_l: number; loads: number; drop_street: string }[]; reload: () => void; notify: Notify }) {
  async function decide(id: number, decision: 'approve' | 'reject') {
    try { await api(`/tanker-tasks/${id}/decision`, { method: 'POST', json: { decision } }); notify(`Tanker task ${decision}d (decision recorded)`); reload() }
    catch (e) { notify(String((e as Error).message), 'err') }
  }
  return (
    <div className="space-y-3">
      <p className="rounded-lg bg-warn-50 p-2 text-[11px] text-warn-700">Deficits are <b>estimates from the hydraulic simulation</b> against a 60% lifeline satisfaction: D = Σ Rᵢ·max(0, 0.6 − Sᵢ), loads = ⌈D / 10,000 L⌉. Dispatch requires your approval; nothing is sent automatically.</p>
      <div className="label">Recommended after disruptions</div>
      {tankers.length === 0 && <div className="text-xs text-ink-3">No tanker tasks yet. They are generated when a disruption is re-planned.</div>}
      <ul className="space-y-2">
        {tankers.map((t) => (
          <li key={t.id} className="rounded-lg border border-line p-2.5 text-xs">
            <div className="flex items-center justify-between">
              <div className="font-bold">Zone {t.zone} · {t.zone_name}</div>
              <span className={`chip ${t.status === 'approved' ? 'bg-ok-50 text-ok-700' : t.status === 'rejected' ? 'bg-canvas text-ink-3' : 'bg-warn-50 text-warn-700'}`}>{t.status}</span>
            </div>
            <div className="num mt-1 grid grid-cols-3 gap-1 text-ink-2">
              <div><div className="label">Deficit</div><b className="text-ink">{litres(t.deficit_l)}</b></div>
              <div><div className="label">Loads</div><b className="text-ink">{t.loads} × 10 kL</b></div>
              <div><div className="label">People</div><b className="text-ink">{t.affected_population}</b></div>
            </div>
            <div className="mt-1 text-ink-2">Drop point: <b>{t.drop_street}</b></div>
            {t.status === 'recommended' && (
              <div className="mt-2 flex gap-2">
                <button className="btn-primary flex-1 py-1.5 text-xs" onClick={() => decide(t.id, 'approve')}>Approve dispatch</button>
                <button className="btn-ghost flex-1 py-1.5 text-xs" onClick={() => decide(t.id, 'reject')}>Reject</button>
              </div>
            )}
            {t.decided_by && <div className="mt-1 text-[11px] text-ink-3">Decided by {t.decided_by}</div>}
          </li>
        ))}
      </ul>
      <div className="label">Current plan — zones below lifeline</div>
      <table className="num w-full text-xs">
        <tbody>
          {preview.map((p) => <tr key={p.zone} className="border-t border-line"><td className="py-1 font-semibold">{p.zone} · {p.zone_name}</td><td className="text-right">{litres(p.deficit_l)}</td><td className="text-right">{p.loads} loads</td></tr>)}
          {preview.length === 0 && <tr><td className="py-1 text-ink-3">All zones at or above lifeline in the live plan.</td></tr>}
        </tbody>
      </table>
    </div>
  )
}

// ------------------------------------------------------------------ field / routes
export function FieldPanel({ routes, state, reload, notify }: { routes: VmRoute[]; state: State; reload: () => void; notify: Notify }) {
  async function completeDue() {
    try { const r = await api<{ completed: number }>(`/demo/complete-due-steps?network_id=${state.network.id}`, { method: 'POST' }); notify(`Simulated field completion of ${r.completed} due steps`); reload() }
    catch (e) { notify(String((e as Error).message), 'err') }
  }
  return (
    <div className="space-y-3">
      {state.demo_mode && <button className="btn-ghost w-full text-xs" onClick={completeDue}>Demo: mark all steps due before {fmtMin(state.now_min)} as done</button>}
      {routes.map((r) => (
        <div key={r.valveman.id} className="rounded-lg border border-line">
          <div className="flex items-center justify-between border-b border-line px-2.5 py-1.5 text-xs">
            <div><b>{r.valveman.name}</b> · {r.valveman.mode} · route v{r.route?.version ?? '–'}</div>
            <div className="flex items-center gap-2">
              <span className="num text-ink-3">{r.route ? metres(r.route.distance_m) : ''}</span>
              <a className="font-semibold text-water-700 underline" href={`/valveman/${r.valveman.id}`} target="_blank" rel="noreferrer">open card</a>
            </div>
          </div>
          <ol className="num divide-y divide-line text-[11px]">
            {r.steps.map((s) => (
              <li key={s.id} className="flex items-center gap-2 px-2.5 py-1">
                <span className={`h-2 w-2 rounded-full ${s.status === 'done' ? 'bg-ok-500' : s.status === 'cant_do' ? 'bg-dry-500' : 'bg-line'}`} />
                <span className="w-10 font-semibold">{fmtMin(s.target_min)}</span>
                <span className="w-12">{s.valve.replace('V_', 'V-')}</span>
                <span className="flex-1">{s.action} {turnsLabel(s.turns)}t</span>
                <span className="text-ink-3">{Math.round(s.travel_min)} min travel</span>
                {s.reason && <span className="text-dry-700">{s.reason}</span>}
              </li>
            ))}
            {r.steps.length === 0 && <li className="px-2.5 py-2 text-ink-3">No steps assigned.</li>}
          </ol>
        </div>
      ))}
    </div>
  )
}
