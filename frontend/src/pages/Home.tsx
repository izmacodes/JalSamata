import { Link } from 'react-router-dom'
import { Brand, SyntheticBadge } from '../components/Brand'

const SURFACES = [
  { to: '/engineer', title: 'Engineer console', who: 'Municipal water engineer', body: 'Hydraulic network map, equity metrics, schedule optimization, resident-report calibration, disruption re-planning and tanker approval.' },
  { to: '/valveman', title: 'Valveman route card', who: 'Field operator (installable, offline)', body: 'One valve operation per screen with target time, turns, travel and Done / Can’t do. Works without network and syncs later.' },
  { to: '/r/g5', title: 'Resident reporting', who: 'Any household, no app or login', body: 'Opened from a street QR code or SMS link. Three taps: water came, low pressure or no water. English, हिन्दी, ಕನ್ನಡ, தமிழ்.' },
]

export default function Home() {
  return (
    <div className="mx-auto max-w-5xl px-6 py-10">
      <div className="flex items-center justify-between"><Brand subtitle="Equity-aware valve scheduling for intermittent piped water supply" /><SyntheticBadge /></div>
      <h1 className="mt-10 max-w-3xl text-3xl font-bold leading-tight tracking-tight">Every street gets its fair share of the supply window — not just the ones nearest the tank.</h1>
      <p className="mt-3 max-w-3xl text-ink-2">JalSamata simulates the ward with EPANET pressure-dependent hydraulics, schedules valve openings to improve population-weighted fairness, turns schedules into valveman routes, learns real demand from resident reports, and re-plans after bursts, power cuts and source shortfalls.</p>
      <div className="mt-8 grid gap-4 md:grid-cols-3">
        {SURFACES.map((s) => (
          <Link key={s.to} to={s.to} className="panel group p-5 transition-shadow hover:shadow-md">
            <div className="label">{s.who}</div>
            <div className="mt-1 text-lg font-bold group-hover:text-water-700">{s.title} →</div>
            <p className="mt-2 text-sm leading-relaxed text-ink-2">{s.body}</p>
          </Link>
        ))}
      </div>
      <p className="mt-10 text-xs leading-relaxed text-ink-3">Decision support only: JalSamata never operates physical valves and never dispatches tankers without an engineer’s approval. The demo ward, its populations and its resident reports are synthetic.</p>
    </div>
  )
}
