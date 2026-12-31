'use client'
import { memo, useEffect, useMemo, useRef } from 'react'
import { Row } from '../api'

type Car = { at: number; rate: number }

/** The road itself. Kept apart so new timing never redraws it. */
const Road = memo(function Road({ d, x, y }: { d: string; x: number; y: number }) {
  return <><path d={d} className="edge" /><path d={d} className="road" /><circle cx={x} cy={y} r={9} className="sf" /></>
})

/** Cars placed on the circuit from lap timing. `speed` is how fast the clock runs. */
export default function TrackMap({ trace, rows, speed }: { trace: [number, number, number][]; rows: Row[]; speed: number }) {
  const dots = useRef(new Map<string, SVGGElement>())
  const cars = useRef(new Map<string, Car>()) // what is on screen now
  const base = useRef({ at: 0, rows, speed })
  // Only new timing moves the reference point, not any other redraw.
  if (base.current.rows !== rows || base.current.speed !== speed) base.current = { at: performance.now(), rows, speed }

  // Live updates resend the same trace each time, so compare contents rather than identity.
  const key = `${trace.length}:${trace[0]?.join()}:${trace[trace.length >> 1]?.join()}`
  const g = useMemo(() => {
    const xs = trace.map((p) => p[1]), ys = trace.map((p) => p[2])
    const x0 = Math.min(...xs), y1 = Math.max(...ys)
    const w = Math.max(...xs) - x0, h = y1 - Math.min(...ys)
    const k = 1000 / Math.max(w, h)
    const pts = trace.map(([f, x, y]) => [f, (x - x0) * k, (y1 - y) * k])
    return { pts, w: w * k, h: h * k, d: 'M' + pts.map((p) => `${p[1].toFixed(1)} ${p[2].toFixed(1)}`).join('L') + 'Z' }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let raf = 0, last = performance.now()
    const place = (f: number) => {
      const p = g.pts
      let i = p.findIndex((q) => q[0] > f)
      if (i < 0) i = p.length
      const a = p[(i - 1 + p.length) % p.length], b = p[i % p.length]
      const span = (b[0] - a[0] + 1) % 1 || 1
      const u = Math.min(1, ((f - a[0] + 1) % 1) / span)
      return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]
    }
    const loop = (now: number) => {
      const { at, rows, speed } = base.current, dt = Math.min(0.04, (now - last) / 1000)
      last = now
      for (const r of rows) {
        const el = dots.current.get(r.code)
        if (!el) continue
        if (r.progress == null || r.out) { el.style.opacity = '0'; cars.current.delete(r.code); continue }
        const rate = speed / (r.last || 90), goal = r.progress + ((performance.now() - at) / 1000) * rate
        const c = cars.current.get(r.code)
        if (!c) cars.current.set(r.code, { at: goal, rate })
        else {
          // Drive on at lap pace and ease towards the new timing. Jump only after a skip.
          const off = ((((goal - c.at) % 1) + 1.5) % 1) - 0.5
          if (Math.abs(off) > 0.12) c.at = goal
          else c.at += speed ? Math.max(0, rate * dt + off * Math.min(1, dt * 1.5)) : off * Math.min(1, dt * 6)
        }
        const [x, y] = place((((cars.current.get(r.code)!.at) % 1) + 1) % 1)
        el.style.opacity = '1'
        el.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [g])

  // Fixed order, so a change of position never rebuilds a dot.
  const fixed = [...rows].sort((a, b) => a.code.localeCompare(b.code))
  return (
    <svg className="tmap" viewBox={`-50 -50 ${g.w + 100} ${g.h + 100}`} role="img" aria-label="Estimated car positions on track">
      <Road d={g.d} x={g.pts[0][1]} y={g.pts[0][2]} />
      {fixed.map((r) => (
        <g key={r.code} style={{ opacity: 0 }} ref={(el) => { if (el) dots.current.set(r.code, el); else dots.current.delete(r.code) }}>
          <circle r={15} fill={r.color} /><text y={-22} className={(r.pos ?? 99) <= 3 ? 'on' : ''}>{r.code}</text>
        </g>
      ))}
    </svg>
  )
}
