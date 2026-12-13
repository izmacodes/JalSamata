// Offline-first storage for the valveman route card (IndexedDB via idb-keyval).
//  - the latest route is cached per valveman;
//  - Done / Can't-do operations are queued durably and replayed when online.
//    The server is idempotent on client_op_id, so replays never double count.
import { createStore, del, get, set } from 'idb-keyval'
import { ApiError, api } from '../../lib/api'

const store = createStore('jalsamata-valveman', 'kv')

export type Step = {
  id: number
  seq: number
  event_key: string
  valve: string
  zone: string
  zone_name: string
  landmark: string
  lon: number
  lat: number
  action: 'OPEN' | 'CLOSE' | 'SET'
  turns: number
  full_turns: number
  target_min: number
  planned_min: number
  travel_m: number
  travel_min: number
  status: 'pending' | 'done' | 'cant_do'
  reason: string | null
}

export type RoutePayload = {
  valveman: { id: number; name: string; mode: string }
  service_date?: string
  schedule_id?: number
  route: { id: number; version: number; distance_m: number; changes: Change[]; created_at: string } | null
  steps: Step[]
  tolerance_min?: number
  now_min: number
}
export type Change = { event: string; change: string; from_min?: number; to_min?: number; from_turns?: number; to_turns?: number; target_min?: number }

export type QueuedOp = {
  op_id: string
  step_id: number
  event_key: string
  status: 'done' | 'cant_do'
  reason: string | null
  completed_at: string
}

export type Cached = { payload: RoutePayload; fetched_at: number }

const routeKey = (vm: number) => `route:${vm}`
const queueKey = (vm: number) => `queue:${vm}`

export async function cacheRoute(vm: number, payload: RoutePayload) {
  await set(routeKey(vm), { payload, fetched_at: Date.now() } satisfies Cached, store)
}
export async function cachedRoute(vm: number): Promise<Cached | undefined> {
  return get<Cached>(routeKey(vm), store)
}
export async function getQueue(vm: number): Promise<QueuedOp[]> {
  return (await get<QueuedOp[]>(queueKey(vm), store)) ?? []
}
export async function enqueue(vm: number, op: QueuedOp) {
  const q = await getQueue(vm)
  q.push(op)
  await set(queueKey(vm), q, store)
}
export async function clearAll(vm: number) {
  await del(routeKey(vm), store)
  await del(queueKey(vm), store)
}

let flushing = false
/** Replay queued operations in order. Returns number synced; stops at the first network failure. */
export async function flush(vm: number): Promise<{ synced: number; remaining: number }> {
  if (flushing) return { synced: 0, remaining: (await getQueue(vm)).length }
  flushing = true
  let synced = 0
  try {
    let q = await getQueue(vm)
    while (q.length) {
      const op = q[0]
      try {
        await api(`/route-steps/${op.step_id}/complete`, {
          method: 'POST',
          json: { status: op.status, reason: op.reason, client_op_id: op.op_id, completed_at: op.completed_at },
          timeoutMs: 8000,
        })
        synced++
      } catch (e) {
        // 4xx (other than auth/rate) means the server will never accept it: drop it, keep going
        if (!(e instanceof ApiError) || e.status === 401 || e.status === 429 || e.status >= 500) break
      }
      q = q.slice(1)
      await set(queueKey(vm), q, store)
    }
    return { synced, remaining: q.length }
  } finally {
    flushing = false
  }
}
