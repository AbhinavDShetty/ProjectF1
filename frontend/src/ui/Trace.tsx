'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { LapFile, RealLap } from '../lib/lap'

const W = 1000, mins = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(3).padStart(6, '0')}`
type Lane = { name: string; of: (i: number) => number; lo: number; hi: number; y: number; h: number; color: string; step?: boolean; fill?: boolean; text: (i: number) => string }

/** A real recorded lap on a pit wall screen: six channels, a cursor running through them, and the numbers beside. */
export default function Trace({ id, place, on }: { id: string; place: string; on: boolean }) {
  const [lap, setLap] = useState<RealLap | null>(null), [where, setWhere] = useState(place), line = useRef<SVGLineElement>(null), out = useRef<(HTMLElement | null)[]>([]), clock = useRef<HTMLElement>(null), asked = useRef('')
  useEffect(() => {
    if (!on || asked.current === id) return
    asked.current = id
    const get = (c: string) => fetch(`/laps/${c}.json`).then((r) => r.json() as Promise<LapFile>)
    get(id).then((f) => { if (f.lap) { setLap(f.lap); setWhere(place) } else return get('monza').then((m) => { setLap(m.lap); setWhere('Monza') }) }).catch(() => { asked.current = '' })
  }, [on, id, place])
  const lanes = useMemo<Lane[]>(() => {
    if (!lap) return []
    const v = lap.v, n = v.length, g = v.map((_, i) => { const a = Math.max(0, i - 4), b = Math.min(n - 1, i + 4); return (v[b] - v[a]) / 3.6 / ((b - a) * 0.1) / 9.81 })
    return [
      { name: 'Speed', of: (i) => v[i], lo: 40, hi: 350, y: 14, h: 190, color: '#ff3120', fill: true, text: (i) => `${v[i]} km/h` },
      { name: 'Throttle', of: (i) => lap.thr[i], lo: 0, hi: 100, y: 228, h: 62, color: '#4fd08a', text: (i) => `${lap.thr[i]} %` },
      { name: 'Brake', of: (i) => lap.brk[i], lo: 0, hi: 1, y: 308, h: 34, color: '#ff8a5c', step: true, fill: true, text: (i) => (lap.brk[i] ? 'On' : 'Off') },
      { name: 'Gear', of: (i) => lap.gear[i], lo: 1, hi: 8, y: 376, h: 52, color: '#ffd012', step: true, text: (i) => String(lap.gear[i]) },
      { name: 'Revs', of: (i) => lap.rpm[i], lo: 6000, hi: 12600, y: 452, h: 50, color: '#b67bff', text: (i) => lap.rpm[i].toLocaleString('en-GB') },
      { name: 'Force', of: (i) => g[i], lo: -5.6, hi: 2, y: 526, h: 62, color: '#55b4ff', text: (i) => `${g[i] < 0 ? '−' : '+'}${Math.abs(g[i]).toFixed(1)} g` },
    ]
  }, [lap])
  const n = lap?.v.length ?? 1, x = (i: number) => (i / (n - 1)) * W
  const drawn = useMemo(() => lanes.map((l) => {
    const y = (i: number) => l.y + l.h * (1 - Math.max(0, Math.min(1, (l.of(i) - l.lo) / (l.hi - l.lo))))
    let d = `M0 ${y(0).toFixed(1)}`
    for (let i = 1; i < n; i++) d += l.step ? `H${x(i).toFixed(1)}V${y(i).toFixed(1)}` : `L${x(i).toFixed(1)} ${y(i).toFixed(1)}`
    return d
  }), [lanes]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!lap || !on) return
    const put = (i: number) => { line.current?.setAttribute('transform', `translate(${x(i)} 0)`); lanes.forEach((l, k) => { const e = out.current[k]; if (e) e.textContent = l.text(i) }); if (clock.current) clock.current.textContent = mins(i / 10) }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { put(Math.floor(n / 3)); return }
    let raf = 0, last = 0, at = n * 0.06
    const run = (t: number) => { raf = requestAnimationFrame(run); if (last) at = (at + Math.min(0.1, (t - last) / 1000) * 40) % (n - 1); last = t; put(Math.floor(at)) }
    raf = requestAnimationFrame(run)
    return () => cancelAnimationFrame(raf)
  }, [lap, on, lanes]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!lap) return <div className="trace" />
  const marks = lap.sectors[0] && lap.sectors[1] ? [0, lap.sectors[0], lap.sectors[0] + lap.sectors[1]] : [0]
  return (
    <div className="trace">
      <header style={{ '--team': lap.color } as React.CSSProperties}><b>{lap.code}</b><span>{lap.name}<small>{where}, {lap.session} {lap.year}</small></span><strong ref={clock}>0:00.000</strong><em>Lap {mins(lap.time)}</em></header>
      <div className="scope">
        <svg viewBox={`0 0 ${W} 600`} preserveAspectRatio="none">
          <defs>{lanes.map((l, k) => <linearGradient key={k} id={'tr' + k} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={l.color} stopOpacity=".34" /><stop offset="1" stopColor={l.color} stopOpacity="0" /></linearGradient>)}</defs>
          {marks.slice(1).map((t) => <line key={t} className="sec" x1={x(t * 10)} x2={x(t * 10)} y1="0" y2="600" />)}
          {[100, 200, 300].map((v) => { const y = 14 + 190 * (1 - (v - 40) / 310); return <line key={v} className="rule" x1="0" x2={W} y1={y} y2={y} /> })}
          {lanes.map((l, k) => <g key={l.name}><line className="foot" x1="0" x2={W} y1={l.y + l.h} y2={l.y + l.h} />{l.fill && <path d={`${drawn[k]}V${l.y + l.h}H0Z`} fill={`url(#tr${k})`} />}<path d={drawn[k]} className="ln" stroke={l.color} /></g>)}
          <line ref={line} className="cur" y1="0" y2="600" />
        </svg>
        {marks.map((t, i) => <i key={t} className="secname" style={{ left: `${x(t * 10) / 10}%` }}>S{i + 1}</i>)}
      </div>
      <ul>{lanes.map((l, k) => <li key={l.name} style={{ top: `${l.y / 6}%`, '--c': l.color } as React.CSSProperties}><span>{l.name}</span><b ref={(e) => { out.current[k] = e }}>{l.text(0)}</b></li>)}</ul>
    </div>
  )
}
