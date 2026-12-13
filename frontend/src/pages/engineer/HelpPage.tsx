import { BookOpen, ExternalLink, Keyboard, LifeBuoy, ShieldCheck } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { PageHeader } from './Shell'

const STEPS: [string, ReactNode][] = [
  ['Pick the network', <>Use the selector in the header. <b>Saptapur, Dharwad</b> has real streets and terrain with inferred pipes; <b>Demo Ward 7</b> is synthetic.</>],
  ['Read the situation', <>Overview shows the live plan against the manual baseline: fairness (J_w), worst zone, dry streets. Scrub the timeline or press <i>Play day</i>; switch colours to pressure or elevation.</>],
  ['Optimize', <>Overview → Plan → <i>Optimize schedule</i>. A draft appears in 10–30 s with its simulated metrics. Nothing changes in the field yet.</>],
  ['Activate', <>Activate the draft. Completed valve events are frozen and each valveman’s phone receives the new route with a change list.</>],
  ['Listen to residents', <>Reports arrive live (bell, Resident reports page). With enough accepted reports, run Calibration to update zone demand.</>],
  ['Handle disruptions', <>Record a burst, power cut or shortfall; JalSamata re-plans the rest of the day. Tanker recommendations wait for your approval.</>],
]
const GLOSSARY: [string, string][] = [
  ['Satisfaction S', 'Delivered ÷ required water for a street today, capped at 100%.'],
  ['Weighted Jain J_w', 'Population-weighted fairness of S across streets: 1 = everyone gets the same share.'],
  ['Lifeline (60%)', 'Minimum zone satisfaction treated as acceptable; below it the console warns and tankers are considered.'],
  ['Dry street', 'A street receiving under 10% of its requirement.'],
  ['Hydraulic grade', 'Ground elevation + pressure head. Water reaches a street at full flow when the grade is ≥ 10 m above ground.'],
  ['Inferred network', 'Pipes laid along real streets by engineering rules because the utility’s pipe GIS is not available.'],
]

export function HelpPage() {
  return (
    <div className="p-4 lg:p-6">
      <PageHeader title="Help & guide" sub="How to run a supply day with JalSamata, what the numbers mean, and where to get more detail." />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-4">
          <div className="panel p-5">
            <h3 className="flex items-center gap-2 text-sm font-bold"><BookOpen size={16} className="text-water-500" />A supply day in six steps</h3>
            <ol className="mt-3 space-y-3">
              {STEPS.map(([t, b], i) => (
                <li key={t} className="flex gap-3">
                  <span className="num flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-navy-800 text-xs font-bold text-white">{i + 1}</span>
                  <div><div className="text-sm font-bold">{t}</div><p className="text-[13px] leading-relaxed text-ink-2">{b}</p></div>
                </li>
              ))}
            </ol>
          </div>
          <div className="panel p-5">
            <h3 className="text-sm font-bold">Glossary</h3>
            <dl className="mt-3 grid gap-x-6 gap-y-3 md:grid-cols-2">
              {GLOSSARY.map(([k, v]) => <div key={k}><dt className="text-[13px] font-bold">{k}</dt><dd className="text-[13px] leading-relaxed text-ink-2">{v}</dd></div>)}
            </dl>
          </div>
        </div>
        <div className="space-y-4">
          <div className="panel p-5">
            <h3 className="flex items-center gap-2 text-sm font-bold"><Keyboard size={16} className="text-water-500" />Shortcuts</h3>
            <ul className="mt-2 space-y-1.5 text-[13px] text-ink-2">
              <li><kbd className="rounded border border-line bg-canvas px-1.5 text-[11px]">/</kbd> focus search · <kbd className="rounded border border-line bg-canvas px-1.5 text-[11px]">↑ ↓ Enter</kbd> pick a result</li>
              <li><kbd className="rounded border border-line bg-canvas px-1.5 text-[11px]">Esc</kbd> close menus and panels</li>
            </ul>
          </div>
          <div className="panel p-5">
            <h3 className="flex items-center gap-2 text-sm font-bold"><ShieldCheck size={16} className="text-ok-500" />Safety boundaries</h3>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-ink-2">
              <li>JalSamata never operates valves; valvemen do, and confirm each step.</li>
              <li>Tanker dispatch is always an engineer decision, recorded in the audit log.</li>
              <li>All metrics are simulation estimates, not meter readings.</li>
            </ul>
          </div>
          <div className="panel p-5">
            <h3 className="flex items-center gap-2 text-sm font-bold"><LifeBuoy size={16} className="text-water-500" />More detail</h3>
            <ul className="mt-2 space-y-1.5 text-[13px]">
              <li><Link className="font-semibold text-water-700 hover:underline" to="/engineer/data">Data & methods</Link><span className="text-ink-3"> — sources, assumptions, method types</span></li>
              <li><a className="inline-flex items-center gap-1 font-semibold text-water-700 hover:underline" href="/docs" target="_blank" rel="noreferrer">API reference <ExternalLink size={12} /></a><span className="text-ink-3"> — interactive OpenAPI</span></li>
              <li className="text-ink-3">Repository docs: README, docs/REAL_DATA.md, docs/TEST_PLAN.md</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  )
}
