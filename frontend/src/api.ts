'use client'
import { useEffect, useRef, useState } from 'react'

export type Photo = { src: string; author: string; license: string; page: string }
export type Team = { id: string; name: string; color: string; car: string | null }
export type Driver = {
  id: string; name: string; first: string; last: string; code: string; number: string | null
  country: string; cc: string; nationality: string; born: string; died: string | null; birthplace: string
  titles: number; starts: number; wins: number; podiums: number; poles: number; fastest: number; points: number
  from: number; to: number; current: boolean; team: Team | null; /** Every team raced for, most starts first. */ teams: string[]; photo: Photo | null; cutout: string | null
}
export type Circuit = {
  id: string; name: string; fullName: string; place: string; country: string; cc: string; type: string; direction: string
  length: number; turns: number; races: number; first: number | null; last: number | null
  current: boolean; photo: Photo | null; path: string | null
}
export type Race = {
  round: number; year: number; name: string; short: string; official: string; start: string
  sessions: { name: string; start: string }[]; laps: number; distance: number; length: number; turns: number
  sprint: boolean; circuit: Circuit; done?: boolean
  winner?: { driver: string; name: string; color: string } | null
  lastWinner?: { year: number; name: string; driver: string } | null
}
export type Pick = {
  id: string; name: string; last: string; code: string; cutout: string | null; photo: Photo | null; team: Team
  win: number; podium: number; points: number; expected: number; dist: number[]; grid: number | null
  factors: { key: string; label: string; value: number }[]; recent: (number | null)[]; trend: number | null; dryWin: number; wetWin: number
}
export type Prediction = {
  race: Race; stage: 'before-qualifying' | 'after-qualifying'; opener: boolean; rain: { chance: number; source: 'forecast' | 'history' | 'none' }; wetRaces: number; trainedOn: number; upTo: string; drivers: Pick[]
}
export type Row = {
  number: number | null; code: string; name: string; team: string; color: string; pos: number | null
  gap?: number | string | null; interval?: number | string | null; lap?: number; last?: number | null; best?: number | null
  tyre?: string | null; tyreAge?: number | null; pits?: number; inPit?: boolean; out: boolean; progress?: number | null; win?: number; podium?: number
}
export type Snap = {
  session: { key: number; name: string; circuit: string; country: string; year: number }
  t: number; lap: number; totalLaps: number | null; state: string; official?: boolean; rows: Row[]
  fastest: { code: string; time: number } | null
  weather: { air: number; track: number; rain: boolean; wind: number; humidity: number } | null
  messages: { t: number; lap: number | null; flag: string | null; text: string }[]
  trace?: [number, number, number][]
}
export type Article = { source: string; title: string; summary: string; link: string; image: string | null; time: number | null }

const cache = new Map<string, unknown>()

export async function get<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch('/api' + path, init)
  if (!r.ok) {
    const body = await r.json().catch(() => null)
    throw new Error(body?.detail || 'The data server did not respond. Try again in a minute.')
  }
  return r.json()
}

/** Fetch with an in-memory cache. `every` re-fetches on an interval (ms). */
export function useApi<T>(path: string | null, every?: number) {
  const [state, set] = useState<{ path: string | null; data?: T; error?: string }>({ path })
  useEffect(() => {
    if (!path) return
    let on = true
    const load = () =>
      get<T>(path).then(
        (data) => { cache.set(path, data); if (on) set({ path, data }) },
        (e: Error) => on && set((s) => ({ path, data: s.path === path ? s.data : undefined, error: e.message })),
      )
    load()
    const id = every ? setInterval(load, every) : undefined
    return () => { on = false; clearInterval(id) }
  }, [path, every])
  const mine = state.path === path
  return { data: (mine && state.data) || (path ? (cache.get(path) as T | undefined) : undefined), error: mine ? state.error : undefined }
}

/** Keep showing the last value while the next one loads, so controls stay in place. */
export function useLast<T>(v: T | undefined) {
  const old = useRef(v)
  useEffect(() => { if (v !== undefined) old.current = v }, [v])
  return v ?? old.current
}

export const pct = (v: number) => (v > 0 && v < 0.01 ? '<1%' : Math.round(v * 100) + '%')
export const lapTime = (s?: number | null) =>
  s == null ? '–' : `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, '0')}`
export const day = (iso: string, o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) =>
  new Date(iso).toLocaleDateString('en-GB', o)
export const flag = (cc: string) => `https://flagcdn.com/w40/${cc.toLowerCase()}.png`
export const ordinal = (n: number) => n + (['th', 'st', 'nd', 'rd'][(n % 100 >> 3) ^ 1 && n % 10 < 4 ? n % 10 : 0])
