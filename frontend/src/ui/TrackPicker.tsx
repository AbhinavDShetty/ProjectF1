'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Circuit, day, flag, Race } from '../api'
import { Link } from './Link'

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** The whole season on one rail. Point at a track to read its name, press it to go there, or type to find it. */
export default function TrackPicker({ list, at, races, onPick, open }: { list: Circuit[]; at: number; /** In the same order as the list: adds round numbers and dates. */ races?: Race[]; onPick?: (i: number) => void; /** Stops open the track's page instead. */ open?: boolean }) {
  const rail = useRef<HTMLDivElement>(null), router = useRouter(), [q, setQ] = useState(''), [over, setOver] = useState<number | null>(null)
  const hits = useMemo(() => { const s = plain(q.trim()); return s ? list.map((c, i) => ({ c, i })).filter(({ c, i }) => plain([c.name, c.fullName, c.place, c.country, races?.[i]?.name ?? ''].join(' ')).includes(s)) : [] }, [list, races, q])
  useEffect(() => {
    const box = rail.current, el = box?.children[at] as HTMLElement | undefined
    if (box && el) box.scrollTo({ left: el.offsetLeft - box.clientWidth / 2 + el.offsetWidth / 2, behavior: 'smooth' })
  }, [at])
  const take = (i: number) => { setQ(''); setOver(null); if (open) router.push(`/tracks/${list[i].id}`); else onPick?.(i) }
  const step = (d: number) => { const i = (at + d + list.length) % list.length; setOver(null); if (onPick) onPick(i); else take(i) }
  const next = races?.findIndex((r) => !r.done) ?? -1, show = over ?? at, c = list[show], r = races?.[show]
  const state = (i: number) => (races?.[i].done ? 'Raced' : i === next ? 'Next race' : 'To come')
  return (
    <div className="picker" role="group" aria-label="Choose a track" onKeyDown={(e) => { if ((e.target as HTMLElement).tagName === 'INPUT') return; if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); step(e.key === 'ArrowRight' ? 1 : -1) } }}>
      <div className="phead">
        {c && <p className={over != null && over !== at ? 'peek' : ''}><strong>{c.name}</strong><img className="flag" src={flag(c.cc)} alt="" width={28} height={20} /><span>{r ? <>Round {r.round}, {day(r.start)}<i>{state(show)}</i></> : c.country}</span></p>}
        {next >= 0 && next !== at && <button className="mini" onClick={() => take(next)}>Go to the next race</button>}
        <div className="pfind"><label><svg viewBox="0 0 20 20" width="18" aria-hidden><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 5 5" /></svg><input type="search" value={q} placeholder="Find a track" aria-label="Find a track or country" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) take(hits[0].i); if (e.key === 'Escape') setQ('') }} /></label>
          {q.trim() && <ul>{hits.slice(0, 6).map(({ c, i }) => <li key={c.id}><button onClick={() => take(i)}><img className="flag" src={flag(c.cc)} alt="" width={24} height={17} /><b>{c.name}</b><small>{c.country}</small></button></li>)}{!hits.length && <li className="pnone">No track matches.</li>}</ul>}</div>
      </div>
      <div className="prow">
        <button className="parrow" onClick={() => step(-1)} aria-label="Previous track"><svg viewBox="0 0 24 24" aria-hidden><path d="M15 4 7 12l8 8" /></svg></button>
        <div ref={rail} className="stops" onPointerLeave={() => setOver(null)}>
          {list.map((x, i) => {
            const cls = 'stop' + (i === at ? ' at' : '') + (races?.[i].done ? ' done' : '') + (i === next ? ' next' : ''), when = races ? day(races[i].start) : ''
            const inner = <><svg className="outline" viewBox="0 0 500 500" aria-hidden>{x.path && <path d={x.path} />}</svg>{races ? <small>{i === next && i !== at ? 'Next' : when}</small> : <img className="flag" src={flag(x.cc)} alt="" width={22} height={16} loading="lazy" />}</>
            const on = { className: cls, 'aria-label': x.name + (races ? `, ${when}, ${state(i).toLowerCase()}` : ''), onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') setOver(i) }, onFocus: () => setOver(i), onBlur: () => setOver(null) }
            return open ? <Link key={x.id} {...on} aria-current={i === at || undefined} href={`/tracks/${x.id}`}>{inner}</Link> : <button key={x.id} {...on} aria-pressed={i === at} onClick={() => take(i)}>{inner}</button>
          })}
        </div>
        <button className="parrow" onClick={() => step(1)} aria-label="Next track"><svg viewBox="0 0 24 24" aria-hidden><path d="m9 4 8 8-8 8" /></svg></button>
      </div>
    </div>
  )
}
