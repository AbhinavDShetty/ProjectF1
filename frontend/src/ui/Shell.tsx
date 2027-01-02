'use client'
import Lenis from 'lenis'
import { usePathname, useRouter } from 'next/navigation'
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { Circuit, day, Driver, Race, useApi } from '../api'
import { GROUPS } from '../lib/pages'
import { Link } from './Link'
import { AccountProvider, Flame, today, useAccount } from './Account'
import Air from './Air'
import { Countdown, Outline } from './bits'

// Only what people come for most. Every other page is in the menu.
const MAIN = [['/predictions', 'Predictions'], ['/live', 'Live'], ['/calendar', 'Calendar'], ['/tracks', 'Tracks'], ['/drivers', 'Drivers']]
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

const until = (t: string) => { const d = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5); return d <= 0 ? 'Race day' : d === 1 ? 'Tomorrow' : `In ${d} days` }

let lenis: Lenis | undefined

/** Find any page, driver or track. Lives at the top of the menu; Ctrl or Cmd + K opens it from anywhere. */
function Search({ q, setQ, close }: { q: string; setQ: (v: string) => void; close: () => void }) {
  const router = useRouter(), [hot, setHot] = useState(0), s = plain(q.trim())
  // Both lists are only fetched once someone starts to type.
  const drivers = useApi<Driver[]>(s ? '/drivers' : null).data, tracks = useApi<Circuit[]>(s ? '/circuits' : null).data
  const hits = useMemo(() => {
    if (!s) return []
    const pages = GROUPS.flatMap(([, p]) => p).map(([href, name]) => ({ href, name, kind: 'Page', rank: 9e9 }))
    const d = (drivers ?? []).map((x) => ({ href: '/drivers/' + x.id, name: x.name, kind: x.current ? x.team?.name ?? 'Driver' : `Driver, ${x.from === x.to ? x.from : `${x.from}–${x.to}`}`, rank: (x.current ? 1e6 : 0) + x.wins * 100 + x.starts, pic: x.photo?.src }))
    const t = (tracks ?? []).map((x) => ({ href: '/tracks/' + x.id, name: x.name, kind: `Track, ${x.country}`, rank: (x.current ? 1e6 : 0) + x.races * 100, more: x.fullName + x.place + x.country, pic: x.photo?.src }))
    const first = (n: string) => +plain(n).split(' ').some((w) => w.startsWith(s))
    return [...pages, ...d, ...t].filter((h) => plain(h.name + ' ' + ('more' in h ? h.more : '')).includes(s)).sort((a, b) => first(b.name) - first(a.name) || b.rank - a.rank).slice(0, 10)
  }, [s, drivers, tracks])
  const go = (h?: { href: string }) => { if (h) { close(); router.push(h.href) } }
  return (
    <div className="msearch" role="search">
      <label><svg viewBox="0 0 20 20" width="24" aria-hidden><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 5 5" /></svg>
        <input id="site-search" type="search" value={q} placeholder="Search drivers, tracks and pages" autoComplete="off" role="combobox" aria-label="Search" aria-expanded={!!s} aria-controls="hits" aria-activedescendant={hits[hot] ? 'hit' + hot : undefined}
          onChange={(e) => { setQ(e.target.value); setHot(0) }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setHot(Math.min(hits.length - 1, hot + 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setHot(Math.max(0, hot - 1)) }
            if (e.key === 'Enter') go(hits[hot])
            if (e.key === 'Escape' && q) { e.stopPropagation(); setQ('') }
          }} /><kbd>Ctrl K</kbd></label>
      {s && <ul id="hits" role="listbox" aria-label="Results">{hits.map((h, i) => <li key={h.href} id={'hit' + i} role="option" aria-selected={i === hot} onPointerMove={() => setHot(i)} onClick={() => go(h)}>
        <span className="hpic" aria-hidden>{'pic' in h && typeof h.pic === 'string' ? <img src={h.pic} alt="" loading="lazy" /> : h.name.split(' ').map((w) => w[0]).filter((c) => /\p{L}/u.test(c)).slice(0, 2).join('')}</span><b>{h.name}</b><small>{h.kind}</small></li>)}</ul>}
      {s && !hits.length && <p>{drivers && tracks ? 'Nothing found. Check the spelling or try a surname.' : 'Loading drivers and tracks…'}</p>}
    </div>
  )
}

/** Browser reminders for people who turned them on from the calendar page. */
function Reminders() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const read = () => setOn('Notification' in window && Notification.permission === 'granted' && localStorage.getItem('apex-remind') === '1')
    read(); addEventListener('apex-remind', read)
    return () => removeEventListener('apex-remind', read)
  }, [])
  const { data } = useApi<Race>(on ? '/next-race' : null, 3600000)
  useEffect(() => {
    if (!on || !data) return
    const check = () => {
      for (const s of data.sessions) {
        const min = (new Date(s.start).getTime() - Date.now()) / 60000, key = 'apex-told-' + s.start
        if (min > 0 && min <= 15 && !localStorage.getItem(key)) {
          localStorage.setItem(key, '1')
          new Notification(`${data.short}: ${s.name}`, { body: `Starts in ${Math.ceil(min)} minutes.`, icon: '/icon.svg' })
        }
      }
    }
    check()
    const id = setInterval(check, 30000)
    return () => clearInterval(id)
  }, [on, data])
  return null
}

/** Every page on one sheet, with the next race beside it. Replaces a "More" menu on every screen size. */
function Sheet({ open, close, here, next }: { open: boolean; close: () => void; here: (h: string) => boolean; next?: Race }) {
  const [q, setQ] = useState('')
  useEffect(() => { if (!open) setQ('') }, [open])
  let i = 0
  return (
    <nav id="menu" aria-label="All pages" className={open ? 'menu open' : 'menu'} inert={!open} data-lenis-prevent>
      <Search q={q} setQ={setQ} close={close} />
      {!q.trim() && <div className="menugrid">
        {GROUPS.map(([title, pages]) => (
          <div key={title} className="mgroup"><h2 style={{ '--i': i } as React.CSSProperties}>{title}</h2>
            <ul>{pages.map(([href, name, what]) => <li key={href} style={{ '--i': i++ } as React.CSSProperties}><Link href={href} aria-current={here(href) ? 'page' : undefined} onClick={close}><b>{name}</b><small>{what}</small></Link></li>)}</ul></div>
        ))}
        {next && <Link className="mnext" href={`/tracks/${next.circuit.id}`} onClick={close} style={{ '--i': 6 } as React.CSSProperties}>
          <Outline path={next.circuit.path} /><span>Next race, {day(next.start, { day: 'numeric', month: 'long' })}</span><strong>{next.short}</strong>{open && <Countdown to={next.start} />}</Link>}
      </div>}
    </nav>
  )
}

/** Five red lights come on as the page ends, like a race start. */
function Footer({ next }: { next?: Race }) {
  return (
    <footer>
      <div className="kerb" aria-hidden />
      <div className="gantry" aria-hidden>{[0, 1, 2, 3, 4].map((k) => <i key={k} style={{ '--k': k } as React.CSSProperties}><b /><b /></i>)}</div>
      <div className="foot">
        <div className="fnext">
          {next ? <><p>Round {next.round}, {day(next.start, { weekday: 'long', day: 'numeric', month: 'long' })}</p><h2>Next stop, {next.short}</h2><Countdown to={next.start} />
            <div className="controls"><Link className="slant" href="/play">Pick your podium</Link><Link className="mini" href="/calendar">Set a reminder</Link></div></> : <h2>Apex</h2>}
        </div>
        <nav aria-label="Footer">{GROUPS.map(([title, pages]) => <div key={title}><h3>{title}</h3><ul>{pages.map(([href, name]) => <li key={href}><Link href={href}>{name}</Link></li>)}</ul></div>)}</nav>
      </div>
      <div className="fword" aria-hidden><span>Apex</span></div>
      <div className="flegal"><p>Unofficial fan project, not associated with Formula 1. Data from FastF1, Jolpica, F1DB, OpenF1, ESPN, Open-Meteo, Sentinel-2 cloudless by EOX and OpenStreetMap contributors. <Link href="/credits">Photo credits</Link>, <Link href="/privacy">privacy</Link>, <Link href="/terms">terms</Link></p>
        <button className="mini" onClick={() => (lenis ? lenis.scrollTo(0, { duration: 1.4 }) : scrollTo({ top: 0 }))}>Back to the top</button></div>
    </footer>
  )
}

/** Streak flame and the way in, or your name once you are. */
function Me({ here }: { here: (h: string) => boolean }) {
  const { ready, user, streak } = useAccount(), n = streak?.current ?? 0, did = !!streak?.days.some(([d]) => d === today())
  return <>
    <Link href="/streak" className={'streakchip' + (did && n ? ' did' : '')} aria-current={here('/streak') ? 'page' : undefined} aria-label={`Streak: ${n} ${n === 1 ? 'day' : 'days'}${did ? '' : '. Today is still to do'}`}><Flame lit={n > 0} /><b>{n}</b></Link>
    {user && <Link href="/account" className="slant signin me" aria-current={here('/account') ? 'page' : undefined} aria-label={`Your account, ${user.name}`}><span>{user.name}</span></Link>}
    {ready && !user && <Link href="/login" className="slant signin" aria-current={here('/login') ? 'page' : undefined}>Sign in</Link>}
  </>
}

export default function Shell({ children }: { children: ReactNode }) { return <AccountProvider><Frame>{children}</Frame></AccountProvider> }

function Frame({ children }: { children: ReactNode }) {
  const path = usePathname()
  const [open, setOpen] = useState(false)
  const [away, setAway] = useState(false)
  const burger = useRef<HTMLButtonElement>(null), nav = useRef<HTMLElement>(null), dot = useRef<HTMLElement>(null)
  const { data: next } = useApi<Race>('/next-race')
  const { data: live } = useApi<{ active: boolean }>('/live', 60000)
  const here = (href: string) => path === href || path.startsWith(href + '/')

  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    lenis = new Lenis({ autoRaf: true, anchors: true })
    return () => { lenis?.destroy(); lenis = undefined }
  }, [])
  useEffect(() => {
    setOpen(false); setAway(false)
    lenis?.scrollTo(0, { immediate: true, force: true })
  }, [path])
  useEffect(() => {
    let last = scrollY
    const roll = () => {
      if (Math.abs(scrollY - last) > 6) { setAway(scrollY > last && scrollY > 300); last = scrollY }
    }
    roll(); addEventListener('scroll', roll, { passive: true })
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen(true); setTimeout(() => document.getElementById('site-search')?.focus(), 60) }
      if (e.key === 'Escape') { setOpen(false); burger.current?.focus({ preventScroll: true }) }
    }
    addEventListener('keydown', key)
    return () => { removeEventListener('scroll', roll); removeEventListener('keydown', key) }
  }, [])
  useEffect(() => { if (open) lenis?.stop(); else lenis?.start() }, [open])

  // The marker slides to the hovered link and back to the current one.
  const mark = (el?: Element | null) => {
    const to = (el ?? nav.current?.querySelector('[aria-current=page]')) as HTMLElement | null
    if (!dot.current) return
    dot.current.style.opacity = to ? '1' : '0'
    if (to) { dot.current.style.width = to.offsetWidth + 'px'; dot.current.style.transform = `translateX(${to.offsetLeft}px)` }
  }
  useEffect(() => {
    mark(); document.fonts?.ready.then(() => mark())
    const again = () => mark()
    addEventListener('resize', again)
    return () => removeEventListener('resize', again)
  }, [path])

  return (
    <>
      <Air />
      <a className="skip" href="#main">Skip to content</a>
      <header className={'top' + (away && !open ? ' away' : '') + (open ? ' opened' : '')} onFocus={() => setAway(false)}>
        <Link href="/" className="logo" aria-label="Apex home"><svg viewBox="0 0 46 34" aria-hidden><path className="line" d="M2 31C14 31 17 4 30 4h14" /><path className="hit" d="m21 31 5.500-11H46l-5.500 11z" /></svg><span>Apex</span></Link>
        <nav ref={nav} className="navbar" aria-label="Main" onPointerLeave={() => mark()}>
          {MAIN.map(([href, name]) => (
            <Link key={href} href={href} aria-current={here(href) ? 'page' : undefined} onPointerEnter={(e) => mark(e.currentTarget)}>
              {name === 'Live' && live?.active && <b className="pulse" aria-hidden />}{name}
            </Link>
          ))}
          <span className="mark" ref={dot} aria-hidden />
        </nav>
        {next && <Link href={`/tracks/${next.circuit.id}`} className="nextup" aria-label={`Next race: ${next.short}, ${day(next.start, { day: 'numeric', month: 'long' })}`}><Outline path={next.circuit.path} /><span>{next.short}<small>{until(next.start)}</small></span></Link>}
        <Me here={here} />
        <button ref={burger} className="burger" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)}><span>{open ? 'Close' : 'Menu'}</span><b aria-hidden><i /><i /></b></button>
      </header>
      <Sheet open={open} close={() => setOpen(false)} here={here} next={next} />
      <Reminders />
      <div className="wipe" key={path} aria-hidden><i /><i /><i /></div>
      <main id="main" key={path + 'm'}>{children}</main>
      <Footer next={next} />
    </>
  )
}
