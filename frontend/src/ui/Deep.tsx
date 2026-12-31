'use client'
import { ReactNode, useEffect, useState } from 'react'

/** Links to the parts of a long page. The one being read is marked. */
export function Jump({ to }: { to: [string, string][] }) {
  const [on, set] = useState(''), ids = to.map((t) => t[0]).join()
  useEffect(() => {
    const seen = new Set<string>()
    const o = new IntersectionObserver((es) => { es.forEach((e) => (e.isIntersecting ? seen.add(e.target.id) : seen.delete(e.target.id))); const f = ids.split(',').find((i) => seen.has(i)); if (f) set(f) }, { rootMargin: '-25% 0px -60%' })
    ids.split(',').forEach((i) => { const el = document.getElementById(i); if (el) o.observe(el) })
    return () => o.disconnect()
  }, [ids])
  return <nav className="jump" aria-label="On this page">{to.map(([id, name]) => <a key={id} href={`#${id}`} aria-current={on === id ? 'true' : undefined} onClick={(e) => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) }}>{name}</a>)}</nav>
}

export type Tile = [name: string, value: ReactNode, note?: ReactNode, color?: string]
export const Tiles = ({ of }: { of: Tile[] }) => <dl className="tiles">{of.map(([k, v, p, c]) => <div key={k} style={c ? ({ '--kerb': c } as React.CSSProperties) : undefined}><dt>{k}</dt><dd>{v}</dd>{p && <p>{p}</p>}</div>)}</dl>
export const signed = (v: number, n = 3) => (v < 0 ? '−' : '+') + Math.abs(v).toFixed(n)
