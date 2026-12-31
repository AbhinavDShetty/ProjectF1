'use client'
import dynamic from 'next/dynamic'
import { ReactNode, useEffect, useRef, useState } from 'react'
import scenes from '../../public/scenes/index.json'
import { Link } from './Link'
import type { LapLink } from './Scene3D'
import { Circuit, day, Driver, flag, Photo, Pick, Race } from '../api'

const Track3D = dynamic(() => import('./Track3D'), { ssr: false })
const SCENES = new Set<string>(scenes)
const Scene3D = dynamic(() => import('./Scene3D'), { ssr: false })
const LapStudy = dynamic(() => import('./LapStudy'), { ssr: false })

export const Flag = ({ cc, name }: { cc: string; name: string }) => (
  <img className="flag" src={flag(cc)} alt={name} width={28} height={19} loading="lazy" />
)

export const Outline = ({ path }: { path: string | null }) =>
  path ? <svg className="outline" viewBox="0 0 500 500" aria-hidden><path d={path} /></svg> : null

export function Status({ error, what }: { error?: string; what: string }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => { const id = setTimeout(() => setSlow(true), 7000); return () => clearTimeout(id) }, [])
  if (error) return <p className="status" role="alert">Couldn't load {what}. {error}</p>
  return (
    <div className="status" role="status">
      <span className="lights" aria-hidden><i /><i /><i /><i /><i /></span>
      <p>Loading {what}…{slow && ' The data server may be waking up, which can take a minute.'}</p>
    </div>
  )
}

export function useTitle(t: string) {
  useEffect(() => { document.title = t + ' | Apex' }, [t])
}

/** Text whose letters drive in one after another. */
export const Letters = ({ text }: { text: string }) => (
  <><span className="sr">{text}</span><span className="letters" aria-hidden>{text.split(' ').map((w, i) => <span key={i} className="w">{[...w].map((c, j) => <i key={j} style={{ '--n': i * 3 + j } as React.CSSProperties}>{c}</i>)}</span>)}</span></>
)

/** A number that counts up when it scrolls into view. */
export function Count({ to }: { to: number }) {
  const el = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const node = el.current!
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || to < 2) return
    let raf = 0
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return
      seen.disconnect()
      const t0 = performance.now()
      const step = (t: number) => {
        const f = Math.min(1, (t - t0) / 1100)
        node.textContent = String(Math.round(to * (1 - (1 - f) ** 4)))
        if (f < 1) raf = requestAnimationFrame(step)
      }
      raf = requestAnimationFrame(step)
    })
    seen.observe(node)
    return () => { seen.disconnect(); cancelAnimationFrame(raf); node.textContent = String(to) }
  }, [to])
  return <span ref={el}>{to}</span>
}

export function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  useTitle(title)
  return <header className="pagehead"><h1><Letters text={title} /></h1>{children && <div className="lede">{children}</div>}</header>
}

export const Credit = ({ p }: { p: Photo }) => (
  <a className="credit" href={p.page} target="_blank" rel="noreferrer">Photo: {p.author}, {p.license || 'see source'}</a>
)

/** A picture that falls back to its placeholder if the remote file is gone. */
export function Img({ src, alt, className, fallback, eager, srcSet, sizes }: { src?: string | null; alt: string; className?: string; fallback: ReactNode; eager?: boolean; srcSet?: string; sizes?: string }) {
  const [bad, setBad] = useState(false)
  useEffect(() => setBad(false), [src])
  if (!src || bad) return <>{fallback}</>
  return <img className={className} srcSet={srcSet} sizes={sizes} src={src} alt={alt} decoding="async" loading={eager ? 'eager' : 'lazy'} onError={() => setBad(true)} />
}

export const Initials = ({ d }: { d: { name: string } }) => (
  <span className="initials" role="img" aria-label={`No photo of ${d.name}`}>{d.name.split(' ').map((w) => w[0]).slice(0, 3).join('')}</span>
)

export function DriverCard({ d }: { d: Driver }) {
  return (
    <Link href={`/drivers/${d.id}`} className={'dcard' + (d.cutout ? ' cut' : '')} style={{ '--team': d.team?.color } as React.CSSProperties}>
      <div className="pic">
        {d.cutout && d.number && <span className="num" aria-hidden>{d.number}</span>}
        <Img src={d.cutout?.replace('w_880', 'w_560') ?? d.photo?.src} alt="" fallback={<Initials d={d} />} />
      </div>
      <div className="who"><span>{d.first}</span><strong>{d.last}</strong></div>
      <div className="meta">
        <Flag cc={d.cc} name={d.country} />
        <span>{d.current ? d.team?.name : d.from === d.to ? d.from : `${d.from}–${d.to}`}</span>
        {d.titles > 0 && <b>{d.titles} {d.titles > 1 ? 'titles' : 'title'}</b>}
        {!d.titles && d.wins > 0 && <b>{d.wins} {d.wins > 1 ? 'wins' : 'win'}</b>}
      </div>
    </Link>
  )
}

export function Countdown({ to }: { to: string }) {
  const [now, set] = useState<number | null>(null)
  useEffect(() => { set(Date.now()); const id = setInterval(() => set(Date.now()), 1000); return () => clearInterval(id) }, [])
  const s = now == null ? 0 : Math.max(0, Math.floor((new Date(to).getTime() - now) / 1000))
  if (now != null && !s) return <p className="count now">Race under way</p>
  const parts: [number, string][] = [[Math.floor(s / 86400), 'days'], [Math.floor(s / 3600) % 24, 'hrs'], [Math.floor(s / 60) % 60, 'min'], [s % 60, 'sec']]
  return (
    <div className="count" role="timer" aria-label={`${parts[0][0]} days until the race`}>
      {parts.map(([v, l]) => <div key={l}><b key={v}>{String(v).padStart(2, '0')}</b><span>{l}</span></div>)}
    </div>
  )
}

/** The circuit in its real surroundings when we have a scene for it, else its glowing outline. */
function TrackModel({ c, onLap }: { c: Circuit; onLap: (l: LapLink | null) => void }) {
  const [bad, setBad] = useState<string | null>(null), box = useRef<HTMLDivElement>(null), [near, setNear] = useState(false)
  // The 3D engine and map load only once the panel is close to the screen.
  useEffect(() => {
    const o = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setNear(true); o.disconnect() } }, { rootMargin: '500px' })
    if (box.current) o.observe(box.current)
    return () => o.disconnect()
  }, [])
  if (!near) return <div className="scene" ref={box} />
  if (SCENES.has(c.id) && bad !== c.id) return <Scene3D id={c.id} label={c.fullName} street={c.type === 'STREET'} onFail={() => setBad(c.id)} onLap={onLap} />
  return c.path ? <Track3D path={c.path} label={c.fullName} /> : null
}

/** Big stage: the 3D model with facts over it, and optionally a strip to switch tracks. */
export function TrackPanel({ c, race, list, onPick, photo = true, lead, open }: { c: Circuit; race?: Race; list?: Circuit[]; onPick?: (i: number) => void; photo?: boolean; lead?: boolean; open?: boolean }) {
  const strip = useRef<HTMLDivElement>(null), [lap, setLap] = useState<LapLink | null>(null)
  const at = list?.findIndex((x) => x.id === c.id) ?? -1
  useEffect(() => {
    const box = strip.current, el = box?.children[at] as HTMLElement | undefined
    if (box && el) box.scrollTo({ left: el.offsetLeft - box.clientWidth / 2 + el.offsetWidth / 2, behavior: 'smooth' })
  }, [at])
  const step = (d: number) => list && onPick?.((at + d + list.length) % list.length)
  return (
    <section className={lead ? "stage lead" : "stage"} aria-label={c.fullName}>
      <div className="frame">
        <TrackModel c={c} onLap={setLap} />
        <div className={c.name.length > 9 ? 'title long' : 'title'} key={c.id}>
          <p><Flag cc={c.cc} name={c.country} /> {c.place}, {c.country}</p>
          {lead && !list ? <h1><Letters text={c.name} /></h1> : <h2><Link href={`/tracks/${c.id}`}><Letters text={c.name} /></Link></h2>}
          <dl className="facts">
            {race && <div className="big"><dt>When</dt><dd>{day(race.start, { day: 'numeric' })} <i>{day(race.start, { month: 'short' })}</i></dd></div>}
            <div><dt>Length</dt><dd>{(race?.length ?? c.length).toFixed(3)} <i>km</i></dd></div>
            <div><dt>Turns</dt><dd>{race?.turns ?? c.turns}</dd></div>
            {race ? <div><dt>Laps</dt><dd>{race.laps}</dd></div> : <div><dt>Races held</dt><dd>{c.races}</dd></div>}
            <div><dt>First race</dt><dd>{c.first ?? 'New'}</dd></div>
          </dl>
          {list && <Link className="slant" href={`/tracks/${c.id}`}>Open track page</Link>}
        </div>
        {photo && c.photo && <figure className="shot" key={c.id + 'p'}><Link href={`/tracks/${c.id}`}><img src={c.photo.src} alt={`${c.fullName}. Open track page`} /></Link><figcaption><Credit p={c.photo} /></figcaption></figure>}
      </div>
      {lap && <LapStudy link={lap} />}
      {list && (
        <div className="strip">
          <button onClick={() => step(-1)} aria-label="Previous track">←</button>
          <div ref={strip} data-lenis-prevent-touch>
            {list.map((x, i) => open ? <Link key={x.id} className="tile" aria-current={i === at || undefined} href={`/tracks/${x.id}`}><Outline path={x.path} /><span>{x.name}</span></Link>
              : <button key={x.id} className="tile" aria-pressed={i === at} onClick={() => onPick?.(i)}><Outline path={x.path} /><span>{x.name}</span></button>)}
          </div>
          <button onClick={() => step(1)} aria-label="Next track">→</button>
        </div>
      )}
    </section>
  )
}

export function Bar({ v, max = 1, color }: { v: number; max?: number; color?: string }) {
  return <span className="bar"><i style={{ width: `${Math.max(0.6, (v / max) * 100)}%`, background: color }} /></span>
}

export const favourite = (d: Pick[]) => [...d].sort((a, b) => b.win - a.win)
