export type Metrics = {
  jain_w: number
  mean_s: number
  min_s: number
  objective: number
  dry_nodes: number
  nodes: number
  zone_s: Record<string, number>
  min_zone_s: number
  required_l: number
  delivered_l: number
  deficit_l: number
}
export type Window = { valve: string; open_min: number; close_min: number; turns: number }
export type SimBlock = {
  schedule_id: number
  kind: string
  method: string
  status: string
  windows: Window[]
  metrics: Metrics
  node_s: Record<string, number>
  timeline: { times_min: number[]; cum_s: number[][]; pressure_m: number[][] }
  node_order: string[]
}
export type NodeT = { code: string; zone: string; street_code: string; street_name: string; population: number; required_l: number; elevation: number; lon: number; lat: number }
export type ValveT = { code: string; zone: string; full_turns: number; landmark: string; lon: number; lat: number }
export type PipeT = { id: string; type: string; from: string; to: string; coords: [number, number][]; diameter_mm: number; trunk?: boolean }
export type ZoneT = { code: string; name: string; valve: string; multiplier: number; multiplier_sd: number }
export type EventT = { id: number; key: string; valve: string; action: string; turns: number; target_min: number; status: string; reason: string | null; completed_min: number | null }
export type State = {
  network: NetworkInfo
  service_date: string
  now_min: number
  demo_mode: boolean
  source: { link: string; capacity_lps: number; window_min: [number, number]; esr_head_m?: number; esr_ground_m?: number; esr_staging_m?: number; assumed?: boolean }
  depot: { node: string; label: string; lonlat: [number, number] }
  zones: ZoneT[]
  nodes: NodeT[]
  valves: ValveT[]
  pipes: PipeT[]
  manual: SimBlock | null
  active: SimBlock | null
  events: EventT[]
  events_summary: { total: number; done: number; on_time: number; cant_do: number }
  disruptions: { kind: string; start_min: number; end_min: number | null; pipe: string | null; factor: number }[]
  assumptions: Record<string, number>
}
export type ReportT = {
  id: number; street_code: string; street_name: string; zone: string; node: string; lon: number; lat: number
  category: 'water_came' | 'low_pressure' | 'no_water'; tap_time_min: number | null; channel: string
  status: 'pending' | 'accepted' | 'discounted' | 'rejected'; weight: number; reasons: string[]; synthetic: boolean
  reporter_trust: number; created_at: string
}
export type ReportsResp = { reports: ReportT[]; total: number; by_zone: Record<string, { total: number; accepted: number; discounted: number; rejected: number }> }
export type RouteStepT = { id: number; seq: number; event_key: string; valve: string; zone: string; action: string; turns: number; target_min: number; planned_min: number; travel_m: number; travel_min: number; status: string; lon: number; lat: number; reason: string | null }
export type VmRoute = { valveman: { id: number; name: string; mode: string }; route: { id: number; version: number; distance_m: number } | null; steps: RouteStepT[] }
export type TankerT = { id: number; zone: string; zone_name: string; deficit_l: number; loads: number; drop_node: string; drop_street: string; lon: number; lat: number; affected_population: number; status: string; decided_by: string | null; disruption_id: number | null }
export type ScheduleRow = { id: number; kind: string; status: string; method: string; windows: Window[]; metrics: Metrics; parent_id: number | null; created_at: string; created_by: string }
export type ProvenanceItem = { url?: string; api?: string; dataset?: string; retrieved: string; license: string; attribution: string; doi?: string; cells?: number }
export type NetworkInfo = {
  id: number; name: string; synthetic: boolean
  data_class: 'synthetic' | 'real-geometry-inferred-network' | 'imported'
  area: { key: string; name: string; city: string; bbox: [number, number, number, number] } | null
  provenance: { osm?: ProvenanceItem; elevation?: ProvenanceItem; population?: ProvenanceItem } | null
  summary: { junctions: number; street_pipes_km: number; boundary_streets_closed: number; trunk_km: number; population: number; worldpop_bbox_total: number; elevation_min_m: number; elevation_max_m: number; source_capacity_lps: number } | null
}
export type NetworkRow = { id: number; name: string; synthetic: boolean; data_class: NetworkInfo['data_class']; area: NetworkInfo['area'] }
