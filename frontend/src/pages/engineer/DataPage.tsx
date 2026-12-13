import { useEngineer } from './context'
import { DataPanel } from './DataPanel'
import { PageHeader } from './Shell'

type Kind = 'Physics simulation' | 'Deterministic optimization' | 'Statistical estimation' | 'Statistical surrogate' | 'Operations research' | 'Rule-based' | 'Bayesian reputation'
const KIND_STYLE: Record<Kind, string> = {
  'Physics simulation': 'bg-water-50 text-water-700', 'Deterministic optimization': 'bg-[#eef0fb] text-[#3b4aa0]', 'Statistical estimation': 'bg-[#f3ecfb] text-[#6b3fa0]',
  'Statistical surrogate': 'bg-[#f3ecfb] text-[#6b3fa0]', 'Operations research': 'bg-[#e9f6f6] text-[#0f6f6f]', 'Rule-based': 'bg-canvas text-ink-2', 'Bayesian reputation': 'bg-[#f3ecfb] text-[#6b3fa0]',
}

const METHODS: { name: string; kind: Kind; what: string; inputs: string; validation: string; limits: string }[] = [
  { name: 'Hydraulic simulation', kind: 'Physics simulation', what: 'EPANET 2.2 pressure-dependent demand via WNTR: how much water each street receives under a valve schedule.', inputs: 'Network (.inp), valve openings over time, demand multipliers, disruptions', validation: 'Mass balance vs source capacity, closed-zone and out-of-window tests', limits: 'Only as good as the network data; Saptapur pipes are inferred' },
  { name: 'Schedule optimizer (default)', kind: 'Deterministic optimization', what: 'Physics-informed seed schedules + local search maximising F = J_w·S̄_w − μ·max(0, τ − min S).', inputs: 'Simulation model, supply window, valveman feasibility', validation: 'Improves F on both networks; constraint tests (5-min grid, ¼ turns, routes)', limits: 'Heuristic: no optimality guarantee; beaten by BO on the synthetic ward' },
  { name: 'Bayesian optimization (opt-in)', kind: 'Statistical surrogate', what: 'Gaussian-process surrogate with expected improvement over the same decision space.', inputs: 'Same as optimizer', validation: 'Benchmarked against heuristic and NSGA-II at equal budget (docs/results)', limits: 'Validated only on the synthetic ward' },
  { name: 'Demand calibration', kind: 'Statistical estimation', what: '40-member ensemble Kalman filter updating zone demand multipliers from resident reports.', inputs: 'Accepted reports with weights, current multipliers and uncertainty', validation: 'Noise experiment: helps up to ~10% unreliable reporters, worse at 30%', limits: 'Needs ≥3 reports per zone; sensitive to systematic misreporting' },
  { name: 'Report trust engine', kind: 'Rule-based', what: 'Rejects physically impossible reports, discounts outliers and wrong tap times, applies quorum.', inputs: 'Report, simulated supply at that street, neighbouring reports', validation: 'Unit tests per rule', limits: 'Thresholds are engineering choices, not learned' },
  { name: 'Reporter reputation', kind: 'Bayesian reputation', what: 'Beta(α, β) trust per anonymous device, updated when reports agree with the calibrated model.', inputs: 'Report history (hashed device identity)', validation: 'Direction tests; separation measured in the noise experiment', limits: 'Slow to separate noisy devices (≈0.53 vs 0.67 after 6 days)' },
  { name: 'Valveman routing', kind: 'Operations research', what: 'OR-Tools vehicle routing with time windows: who opens/closes which valve when.', inputs: 'Valve events, locations, travel speed, service times, ±10 min tolerance', validation: 'All events served on time in tests; impossible events reported', limits: 'Straight-line travel distances' },
  { name: 'Insights & tanker estimates', kind: 'Rule-based', what: 'Threshold checks (lifeline 60%, dry < 10%, discounted share > 30%) and deficit → ⌈D/10 000 L⌉ tanker loads.', inputs: 'Simulated state', validation: 'Formula re-computation test', limits: 'Not predictions; tanker dispatch always needs a human decision' },
]

export function DataPage() {
  const { state } = useEngineer()
  if (!state) return null
  const a = state.assumptions
  return (
    <div className="space-y-4 p-4 lg:p-6">
      <PageHeader title="Data & methods" sub="Where every number comes from, what is real and what is assumed, and what kind of method produced it. JalSamata contains no trained machine-learning model and no generative AI." />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[420px_minmax(0,1fr)]">
        <div className="panel p-4"><DataPanel state={state} /></div>
        <div className="space-y-4">
          <div className="panel overflow-hidden">
            <div className="border-b border-line px-4 py-3"><h3 className="text-sm font-bold">Methods and how they are classified</h3></div>
            <div className="divide-y divide-line">
              {METHODS.map((m) => (
                <div key={m.name} className="grid gap-2 px-4 py-3 md:grid-cols-[200px_minmax(0,1fr)]">
                  <div><div className="text-sm font-bold">{m.name}</div><span className={`chip mt-1 ${KIND_STYLE[m.kind]}`}>{m.kind}</span></div>
                  <div className="text-[12.5px] leading-relaxed text-ink-2">
                    <p>{m.what}</p>
                    <p className="mt-1 text-ink-3"><b className="font-semibold text-ink-2">Inputs:</b> {m.inputs} · <b className="font-semibold text-ink-2">Validated by:</b> {m.validation} · <b className="font-semibold text-ink-2">Limits:</b> {m.limits}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="panel p-4">
            <h3 className="text-sm font-bold">Engineering assumptions in force</h3>
            <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3">
              {[['Per-capita demand', `${a.lpcd} lpcd`], ['Full-service pressure', `${a.pdd_required_pressure_m} m`], ['Equity floor τ', String(a.tau)], ['Penalty μ', String(a.mu)], ['Lifeline satisfaction', `${Math.round(a.lifeline_s * 100)}%`], ['Tanker capacity', `${a.tanker_capacity_l.toLocaleString('en-IN')} L`]].map(([k, v]) => (
                <div key={k} className="rounded-lg bg-canvas px-3 py-2"><div className="label">{k}</div><div className="num mt-0.5 text-sm font-bold">{v}</div></div>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-ink-3">Set through environment variables (see docs/ARCHITECTURE.md). Changing them changes every simulation result.</p>
          </div>
        </div>
      </div>
    </div>
  )
}
