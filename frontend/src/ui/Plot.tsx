'use client'
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react'

export type Series = { id: string; color: string; dash?: boolean; pts: [number, number | null][]; dots?: boolean; faint?: boolean }

/** Width of an element, so charts draw at real pixel size and text never shrinks. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null), [w, set] = useState(0)
  useEffect(() => {
    const o = new ResizeObserver((e) => set(Math.round(e[0].contentRect.width)))
    if (ref.current) o.observe(ref.current)
    return () => o.disconnect()
  }, [])
  return [ref, w] as const
}

/** Round tick values covering a range. */
export function ticks(a: number, b: number, n: number) {
  const raw = (b - a) / n || 1, p = 10 ** Math.floor(Math.log10(raw)), s = [1, 2, 5, 10].find((x) => x * p >= raw)! * p, out = []
  for (let v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-6; v += s) out.push(+v.toFixed(6))
  return out
}

const L = 52, B = 22

/** One line chart. `cursor` is an x value shared by every chart that gets the same state. */
export default function Plot({ title, series, x, y, height = 180, cursor, onCursor, fmtY = String, fmtX, labels, bands, step, yTicks = 4, tip, invert, zero, note, onPick }: {
  title: string; series: Series[]; x: [number, number]; y: [number, number]; height?: number; cursor: number | null; onCursor: (v: number | null) => void
  fmtY?: (v: number) => string; fmtX?: (v: number) => string; labels?: boolean; bands?: [number, number, string][]; step?: boolean; yTicks?: number
  tip?: (x: number) => ReactNode; invert?: boolean; zero?: boolean; note?: ReactNode; onPick?: (x: number) => void
}) {
  const [ref, w] = useWidth<HTMLDivElement>()
  const R = labels ? 48 : 12, b = fmtX ? B : 6
  const X = (v: number) => L + ((v - x[0]) / (x[1] - x[0] || 1)) * (w - L - R)
  const Y = (v: number) => { const f = (v - y[0]) / (y[1] - y[0] || 1); return 8 + (invert ? f : 1 - f) * (height - 8 - b) }
  const drawn = useMemo(() => w < 50 ? [] : series.map((s) => {
    let d = '', up = true, py = 0
    for (const [a, v] of s.pts) {
      if (v == null) { up = true; continue }
      const px = X(a), q = Y(Math.max(y[0], Math.min(y[1], v)))
      d += up ? `M${px.toFixed(1)} ${q.toFixed(1)}` : step ? `H${px.toFixed(1)}V${q.toFixed(1)}` : `L${px.toFixed(1)} ${q.toFixed(1)}`
      up = false; py = q
    }
    const end = s.pts.findLast((p) => p[1] != null)
    return { s, d, ex: end ? X(end[0]) : 0, ey: py }
  }), [series, w, height, x[0], x[1], y[0], y[1], invert]) // eslint-disable-line react-hooks/exhaustive-deps
  const ends = useMemo(() => {
    const e = drawn.filter((q) => q.d && !q.s.faint).map((q) => ({ id: q.s.id, x: q.ex, y: q.ey })).sort((a, b) => a.y - b.y)
    e.forEach((q, i) => { if (i && q.y < e[i - 1].y + 14) q.y = e[i - 1].y + 14 })
    for (let i = e.length - 1, m = height - b; i >= 0; i--, m -= 14) e[i].y = Math.min(e[i].y, m)
    return e
  }, [drawn, height, b])
  const at = (e: React.PointerEvent) => { const r = e.currentTarget.getBoundingClientRect(); onCursor(Math.max(x[0], Math.min(x[1], x[0] + ((e.clientX - r.left - L) / (w - L - R)) * (x[1] - x[0])))) }
  const near = (s: Series) => { if (cursor == null) return null; let m: [number, number | null] | null = null; for (const p of s.pts) if (p[1] != null && (!m || Math.abs(p[0] - cursor) < Math.abs(m[0] - cursor))) m = p; return m && Math.abs(m[0] - cursor) < (x[1] - x[0]) / 40 ? m : null }
  return (
    <figure className="plot" ref={ref}>
      <figcaption><b>{title}</b>{cursor != null && tip && <span>{tip(cursor)}</span>}</figcaption>
      {w > 50 && <svg width={w} height={height} role="img" aria-label={title} onPointerMove={at} onPointerDown={at} onClick={onPick && ((e) => { const r = e.currentTarget.getBoundingClientRect(); onPick(Math.max(x[0], Math.min(x[1], x[0] + ((e.clientX - r.left - L) / (w - L - R)) * (x[1] - x[0])))) })} onPointerLeave={(e) => e.pointerType === 'mouse' && onCursor(null)}>
        {bands?.map(([p, q, name], i) => <g key={i}><rect x={X(p)} y={8} width={Math.max(2, X(q) - X(p))} height={height - 8 - b} className="shade"><title>{name}</title></rect></g>)}
        {ticks(y[0], y[1], yTicks).map((v) => <g key={v}><line x1={L} x2={w - R} y1={Y(v)} y2={Y(v)} className={zero && v === 0 ? 'grid base' : 'grid'} /><text x={L - 8} y={Y(v) + 4} textAnchor="end">{fmtY(v)}</text></g>)}
        {fmtX && ticks(x[0], x[1], Math.max(3, Math.floor(w / 130))).map((v) => <text key={v} x={X(v)} y={height - 4} textAnchor="middle">{fmtX(v)}</text>)}
        {drawn.map(({ s, d }) => <g key={s.id} opacity={s.faint ? 0.22 : 1}>
          <path d={d} className="line" stroke={s.color} strokeDasharray={s.dash ? '6 4' : undefined} />
          {s.dots && s.pts.map(([a, v]) => v != null && <circle key={a} cx={X(a)} cy={Y(Math.min(y[1], v))} r={2.4} fill={s.color} />)}
        </g>)}
        {cursor != null && <line x1={X(cursor)} x2={X(cursor)} y1={8} y2={height - b} className="cross" />}
        {cursor != null && drawn.map(({ s }) => { const p = !s.faint && near(s); return p ? <circle key={s.id} cx={X(p[0])} cy={Y(Math.max(y[0], Math.min(y[1], p[1]!)))} r={4.5} fill={s.color} className="ring" /> : null })}
        {labels && ends.map((e) => <text key={e.id} x={e.x + 7} y={e.y + 4} className="end">{e.id}</text>)}
      </svg>}
      {note && <p className="note">{note}</p>}
    </figure>
  )
}

/** A legend entry: a coloured line sample next to a name in plain text colour. */
export const Key = ({ color, dash, children }: { color: string; dash?: boolean; children: ReactNode }) => (
  <span className="key"><svg width="26" height="8" aria-hidden><line x1="1" x2="25" y1="4" y2="4" stroke={color} strokeWidth="3" strokeDasharray={dash ? '6 4' : undefined} /></svg>{children}</span>
)
