export function BrandMark({ size = 28 }: { size?: number }) {
  // A droplet split in two equal halves: "sama" (equal) + "jal" (water).
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#0f2a43" />
      <path d="M32 10c8 11 16 20 16 30a16 16 0 0 1-32 0c0-10 8-19 16-30z" fill="#5fb0f0" />
      <path d="M32 10v46a16 16 0 0 1-16-16c0-10 8-19 16-30z" fill="#ffffff" />
      <rect x="21" y="37" width="22" height="3" rx="1.5" fill="#0f2a43" />
    </svg>
  )
}

export function Brand({ subtitle }: { subtitle?: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <BrandMark />
      <div className="leading-tight">
        <div className="text-[15px] font-bold tracking-tight text-ink">
          Jal<span className="text-water-500">Samata</span>
        </div>
        {subtitle && <div className="text-[11px] text-ink-3">{subtitle}</div>}
      </div>
    </div>
  )
}

export function SyntheticBadge() {
  return (
    <span className="chip bg-warn-50 text-warn-700 border border-[#f1d8a8]" title="All network data, populations and resident reports in this demo are synthetic">
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M5 2.6v3M5 7v.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      SYNTHETIC DATA
    </span>
  )
}
