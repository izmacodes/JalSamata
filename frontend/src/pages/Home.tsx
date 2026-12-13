import { motion } from 'framer-motion'
import { Link } from 'react-router-dom'
import { ArrowRight, Gauge, MapPinned, MessageSquareText, Route as RouteIcon } from 'lucide-react'
import { BrandMark, RealGeometryBadge, SyntheticBadge } from '../components/Brand'

const SURFACES = [
  { to: '/engineer', title: 'Engineer console', who: 'Municipal water engineer', body: 'Satellite map of the network, equity metrics, terrain and hydraulic-grade profiles, schedule optimization, report calibration, disruption re-planning and tanker approval.' },
  { to: '/valveman', title: 'Valveman route card', who: 'Field operator · installable, offline', body: 'One valve operation per screen with target time, turns and travel, plus Done / Can’t do. Works without network and syncs later.' },
  { to: '/r/sp-b16', title: 'Resident reporting', who: 'Any household · no app, no login', body: 'Opened from a street QR code or SMS link. Three taps: water came, low pressure or no water. English, हिन्दी, ಕನ್ನಡ, தமிழ்.' },
]

const NETWORKS = [
  {
    badge: <RealGeometryBadge />, title: 'Saptapur, Dharwad', place: 'Hubballi-Dharwad, Karnataka',
    facts: [['119', 'street junctions'], ['15,468', 'residents (WorldPop)'], ['711–748 m', 'ground (SRTM)'], ['13 km', 'street mains']],
    body: 'Real OpenStreetMap streets and landmarks, SRTM 30 m terrain and WorldPop population. Pipes, ESR and zones are inferred, because the municipal pipe GIS is not public.',
    resident: '/r/sp-b16',
  },
  {
    badge: <SyntheticBadge />, title: 'Demo Ward 7', place: 'Synthetic reference network',
    facts: [['64', 'street nodes'], ['8', 'zones'], ['117 m', 'ESR head'], ['125 L/s', 'source cap']],
    body: 'A fully synthetic ward built to reproduce head-end / tail-end inequity. Used for tests, benchmarks and the noise experiment.',
    resident: '/r/g5',
  },
]

const PILLARS = [
  { icon: Gauge, t: 'Hydraulics, not guesses', b: 'EPANET 2.2 pressure-dependent demand decides who actually gets water.' },
  { icon: MapPinned, t: 'Real streets & terrain', b: 'OpenStreetMap, SRTM elevation and WorldPop population for Dharwad.' },
  { icon: RouteIcon, t: 'Field-ready routes', b: 'OR-Tools turns schedules into valveman rides with time windows.' },
  { icon: MessageSquareText, t: 'Residents close the loop', b: 'Three-tap reports calibrate demand through an ensemble Kalman filter.' },
]

export default function Home() {
  return (
    <div className="min-h-full bg-canvas">
      <section className="contours relative overflow-hidden bg-navy-900 text-white">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(900px_420px_at_85%_0%,rgba(95,176,240,0.22),transparent_60%)]" />
        <div className="relative mx-auto max-w-6xl px-6">
          <nav className="flex items-center justify-between py-5" aria-label="Main">
            <Link to="/" className="flex items-center gap-2.5"><BrandMark size={32} /><span className="text-lg font-extrabold tracking-tight">Jal<span className="text-water-300">Samata</span></span></Link>
            <div className="flex items-center gap-1 text-sm font-semibold">
              <Link to="/valveman" className="hidden rounded-lg px-3 py-2 text-white/75 hover:bg-white/10 hover:text-white sm:block">Valveman app</Link>
              <Link to="/r/sp-b16" className="hidden rounded-lg px-3 py-2 text-white/75 hover:bg-white/10 hover:text-white sm:block">Resident page</Link>
              <Link to="/engineer" className="ml-2 rounded-lg bg-white px-3.5 py-2 text-ink hover:bg-water-50">Engineer sign in</Link>
            </div>
          </nav>
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45 }} className="grid gap-10 pb-16 pt-10 lg:grid-cols-[1.2fr_1fr] lg:items-center lg:pb-24">
            <div>
              <div className="chip border border-white/15 bg-white/5 text-water-100">Equity-aware valve scheduling · intermittent supply</div>
              <h1 className="mt-5 text-4xl font-extrabold leading-[1.06] tracking-[-0.03em] md:text-[54px]">Every street gets its fair share of the supply window.</h1>
              <p className="mt-5 max-w-xl text-[16px] leading-relaxed text-white/70">In towns that get water a few hours a day, streets nearest the tank fill first and the tail end runs dry. JalSamata simulates the network, schedules valves for fairness, routes the valvemen and learns from residents.</p>
              <div className="mt-7 flex flex-wrap gap-2.5">
                <Link to="/engineer" className="btn bg-water-500 px-5 py-2.5 text-white hover:bg-water-700">Open engineer console <ArrowRight size={16} /></Link>
                <a href="#networks" className="btn border border-white/20 px-5 py-2.5 text-white hover:bg-white/10">See the networks</a>
              </div>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white p-5 text-ink shadow-2xl">
              <div className="label">Saptapur, Dharwad · simulated, default demand</div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                {[['Weighted Jain J_w', '0.683', '0.936'], ['Worst zone supplied', '24%', '63%'], ['Mean satisfaction', '57%', '88%'], ['Streets left dry', '19', '2']].map(([l, a, b]) => (
                  <div key={l} className="rounded-xl bg-canvas p-3">
                    <div className="text-[11px] text-ink-3">{l}</div>
                    <div className="num mt-1 text-sm"><span className="text-ink-3 line-through decoration-1">{a}</span> <span className="text-xl font-extrabold text-ink">{b}</span></div>
                  </div>
                ))}
              </div>
              <p className="mt-3 text-[11px] leading-snug text-ink-3">Manual route-order schedule (struck through) vs the heuristic optimizer: 10 s, 87 hydraulic simulations, on the inferred pipe network. Simulation estimates, not field measurements.</p>
            </div>
          </motion.div>
        </div>
      </section>

      <div className="mx-auto max-w-6xl px-6 py-12">
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PILLARS.map((p) => (
            <div key={p.t} className="panel p-5">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-water-50 text-water-700"><p.icon size={18} /></span>
              <div className="mt-3 font-bold">{p.t}</div>
              <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{p.b}</p>
            </div>
          ))}
        </section>

        <section id="networks" className="mt-12 scroll-mt-6">
          <h2 className="label mb-3">Networks</h2>
          <div className="grid gap-4 md:grid-cols-2">
            {NETWORKS.map((n) => (
              <div key={n.title} className="panel p-5">
                <div className="flex items-start justify-between gap-3">
                  <div><div className="text-lg font-bold">{n.title}</div><div className="text-xs text-ink-3">{n.place}</div></div>
                  {n.badge}
                </div>
                <div className="mt-4 grid grid-cols-4 gap-2">
                  {n.facts.map(([v, l]) => <div key={l}><div className="num text-sm font-bold">{v}</div><div className="text-[10px] leading-tight text-ink-3">{l}</div></div>)}
                </div>
                <p className="mt-3 text-sm leading-relaxed text-ink-2">{n.body}</p>
                <div className="mt-3 flex gap-3 text-xs font-semibold">
                  <Link to="/engineer" className="text-water-700 hover:underline">Console →</Link>
                  <Link to={n.resident} className="text-water-700 hover:underline">Resident page →</Link>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-10">
          <h2 className="label mb-3">Three surfaces</h2>
          <div className="grid gap-4 md:grid-cols-3">
            {SURFACES.map((s) => (
              <Link key={s.to} to={s.to} className="panel group p-5 transition-all hover:-translate-y-0.5 hover:shadow-md">
                <div className="label">{s.who}</div>
                <div className="mt-1 text-lg font-bold group-hover:text-water-700">{s.title} →</div>
                <p className="mt-2 text-sm leading-relaxed text-ink-2">{s.body}</p>
              </Link>
            ))}
          </div>
        </section>

        <p className="mt-10 max-w-4xl text-xs leading-relaxed text-ink-3">Decision support only. JalSamata never operates physical valves and never dispatches tankers without an engineer’s approval. The Dharwad network uses real public geodata (© OpenStreetMap contributors, ODbL; NASA SRTM; WorldPop, CC BY 4.0), but its pipes are inferred: it is not the Hubballi-Dharwad Municipal Corporation network. The demo ward, valveman identities and resident reports are synthetic.</p>
      </div>
    </div>
  )
}
