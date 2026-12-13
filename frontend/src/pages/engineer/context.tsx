import { createContext, useContext } from 'react'
import type { NetworkRow, State } from './types'

export type Focus = { lon: number; lat: number; zone?: string; label: string; seq: number }
export type LiveEvent = { seq: number; type: string; data: Record<string, unknown> }

export type EngineerCtx = {
  nid: number
  networks: NetworkRow[]
  switchNetwork: (id: number) => void
  state: State | null
  stateError: string | null
  reloadState: () => Promise<void>
  live: boolean
  lastEvent: LiveEvent | null
  notify: (msg: string, kind?: 'ok' | 'err') => void
  focus: Focus | null
  setFocus: (f: Omit<Focus, 'seq'>) => void
  username: string
}

export const Ctx = createContext<EngineerCtx | null>(null)

export function useEngineer(): EngineerCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('useEngineer outside the engineer shell')
  return c
}
