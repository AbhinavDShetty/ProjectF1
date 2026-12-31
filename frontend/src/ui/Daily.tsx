'use client'
import { useEffect, useMemo, useState } from 'react'
import { Circuit, useApi } from '../api'
import { Link } from './Link'

type Saved = { day: number; pick: string; right: boolean; streak: number }
const KEY = 'apex-daily'
const mix = (n: number) => { let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); return (x ^ (x >>> 16)) >>> 0 }
const today = () => { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5) }

/** One track outline a day to name, the same for everyone. The streak lives on this device. */
export default function Daily() {
  const all = useApi<Circuit[]>('/circuits').data, [saved, setSaved] = useState<Saved | null>(null), [now, setNow] = useState<number | null>(null)
  useEffect(() => { setNow(today()); try { setSaved(JSON.parse(localStorage.getItem(KEY) ?? 'null')) } catch {} }, [])
  const q = useMemo(() => {
    if (!all || now == null) return null
    const pool = all.filter((c) => c.path && c.races >= 5).sort((a, b) => a.id.localeCompare(b.id)), pick = pool[mix(now) % pool.length], rest = pool.filter((c) => c.id !== pick.id), opts = [pick]
    for (let i = 1; opts.length < 4; i++) { const c = rest[mix(now * 31 + i) % rest.length]; if (!opts.includes(c)) opts.push(c) }
    return { pick, opts: opts.sort((a, b) => mix(now + a.id.length * 7 + a.id.charCodeAt(0)) - mix(now + b.id.length * 7 + b.id.charCodeAt(0))) }
  }, [all, now])
  const done = saved?.day === now ? saved : null, alive = saved && now != null && saved.right && saved.day >= now - 1 ? saved.streak : 0
  const guess = (c: Circuit) => {
    if (done || !q || now == null) return
    const right = c.id === q.pick.id, v = { day: now, pick: c.id, right, streak: right ? alive + 1 : 0 }
    setSaved(v); try { localStorage.setItem(KEY, JSON.stringify(v)) } catch {}
  }
  return (
    <div className="daily">
      <div className="dailymap">{q && <svg viewBox="-20 -20 540 540" aria-label="Outline of today's mystery track" role="img" key={q.pick.id}><path d={q.pick.path!} /><path className="runner" d={q.pick.path!} pathLength={100} /></svg>}</div>
      <div>
        <h2>Name today's track</h2>
        <p>A new outline every day. {alive > 0 ? <b>Your streak: {alive} {alive === 1 ? 'day' : 'days'}.</b> : 'Get it right to start a streak.'}</p>
        <div className="guesses">{q ? q.opts.map((c) => <button key={c.id} disabled={!!done} className={done ? (c.id === q.pick.id ? 'yes' : c.id === done.pick ? 'no' : '') : ''} onClick={() => guess(c)}>{c.name}</button>) : [0, 1, 2, 3].map((i) => <button key={i} disabled>…</button>)}</div>
        <p role="status" className="dailysay">{done && q && <>{done.right ? 'Correct.' : `Not this time. It is ${q.pick.name}.`} Come back tomorrow for the next one, or <Link href={`/tracks/${q.pick.id}`}>see {q.pick.name} in 3D</Link>.</>}</p>
      </div>
    </div>
  )
}
