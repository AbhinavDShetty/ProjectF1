'use client'
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { get } from '../api'

export type User = { name: string; email: string; google: boolean; since: string }
/** `days` holds [day, 1 for right or 0 for wrong]. A day is a whole number of days since 1970 on this device's clock. */
export type Streak = { current: number; best: number; right: number; played: number; days: [number, number][] }
type Kept = { day: number; right: boolean; pick?: string; answer?: string }

const KEY = 'apex-days', OLD = 'apex-daily'
export const today = () => { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5) }

/** Answers given without an account live in this browser. */
function kept(): Kept[] {
  try {
    const now = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept[] | null
    if (now) return now
    const old = JSON.parse(localStorage.getItem(OLD) ?? 'null') as { day: number; right: boolean; streak: number } | null // the shape before accounts
    return !old ? [] : old.right ? Array.from({ length: Math.min(400, old.streak) }, (_, i) => ({ day: old.day - old.streak + 1 + i, right: true })) : [{ day: old.day, right: false }]
  } catch { return [] }
}

/** The same rule as the server: right answers on days in a row, alive until a day is missed or wrong. */
function count(rows: Kept[], now: number): Streak {
  const by = new Map(rows.map((r) => [r.day, r.right])), days = [...by].sort((a, b) => a[0] - b[0])
  let current = 0, best = 0, run = 0
  while (by.get((by.has(now) ? now : now - 1) - current)) current++
  for (const [d, ok] of days) { run = ok ? (by.get(d - 1) ? run + 1 : 1) : 0; best = Math.max(best, run) }
  return { current, best, right: days.filter((d) => d[1]).length, played: days.length, days: days.map(([d, ok]) => [d, +ok]) }
}

const post = (path: string, body: object) => get<Record<string, unknown>>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
export { post }

type Account = {
  /** False until the server has said who this is. */ ready: boolean
  user: User | null; google: boolean; streak: Streak | null; refresh: () => Promise<void>; signOut: () => Promise<void>
  /** Today's answer as kept by this browser, for guests. */ guestDay: (day: number) => Kept | undefined
  answered: (k: Kept, streak: Streak | null) => void
}
const Ctx = createContext<Account | null>(null)
export const useAccount = () => useContext(Ctx)!

export function AccountProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<{ user: User | null; streak: Streak | null; google: boolean } | null>(null), [rows, setRows] = useState<Kept[] | null>(null)
  const refresh = useCallback(async () => {
    const day = today(), mine = kept()
    setRows(mine)
    try {
      const r = await get<{ user: User | null; streak: Streak | null; google: boolean }>(`/me?day=${day}`)
      const past = mine.filter((k) => k.pick).map((k) => [k.day, k.pick])
      if (r.user && mine.length) {
        if (past.length) r.streak = (await post('/daily/import', { day, past })) as unknown as Streak
        localStorage.removeItem(KEY); localStorage.removeItem(OLD); setRows([])
      }
      setMe(r)
    } catch { setMe((m) => m ?? { user: null, streak: null, google: false }) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  const value = useMemo<Account>(() => ({
    ready: !!me, user: me?.user ?? null, google: me?.google ?? false, refresh,
    streak: me?.user ? me.streak : rows && count(rows, today()),
    signOut: async () => { await post('/auth/logout', {}); await refresh() },
    guestDay: (day) => rows?.find((k) => k.day === day && k.answer),
    answered: (k, streak) => {
      if (streak) return setMe((m) => m && { ...m, streak })
      const all = [...kept().filter((x) => x.day !== k.day), k].slice(-400)
      setRows(all); try { localStorage.setItem(KEY, JSON.stringify(all)) } catch {}
    },
  }), [me, rows, refresh])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** The streak flame. Grey until today's question is done. */
export const Flame = ({ lit }: { lit: boolean }) => (
  <svg className={lit ? 'flame lit' : 'flame'} viewBox="0 0 24 28" aria-hidden>
    <path d="M13.2 1c.9 4.2-1.3 6.300-3.300 8.600C8.600 11.100 8.100 12.300 8.300 14 6.900 13.300 6.200 12 6.200 10.200 3.500 12.600 2 15.500 2 18.300 2 23.500 6.300 27 12 27s10-3.600 10-8.900c0-4.300-2.300-7-4.600-9.600-1.800-2.100-3.700-4.200-4.200-7.500Z" />
    <path className="core" d="M12.300 13.500c.3 2.300-3.800 4-3.800 7.600 0 2.300 1.600 3.900 3.600 3.900s3.700-1.500 3.700-3.800c0-3-2.700-4.300-3.500-7.700Z" />
  </svg>
)
