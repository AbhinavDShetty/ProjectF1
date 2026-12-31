'use client'
import Lenis from 'lenis'
import { usePathname, useRouter } from 'next/navigation'
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { Circuit, Driver, Race, useApi } from '../api'
import { Link } from './Link'
import Air from './Air'
import { PRO_PAGES, ProProvider, ProSwitch, usePro } from './pro'

const MAIN = [['/predictions', 'Predictions'], ['/live', 'Live'], ['/calendar', 'Calendar'], ['/tracks', 'Tracks'], ['/drivers', 'Drivers'], ['/play', 'Play'], ['/news', 'News']]
const MORE = [['/standings', 'Standings'], ['/what-if', 'What if'], ['/compare', 'Compare']]
const ALL = [...MAIN, ...MORE]
// Hardcore mode puts the engineering pages first and moves the rest under More.
const FRONT = ['/live', '/tracks', '/predictions']
const PRO_MAIN = [...PRO_PAGES, ...MAIN.filter(([h]) => FRONT.includes(h))]
const PRO_MORE = ALL.filter(([h]) => !FRONT.includes(h))
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

let lenis: Lenis | undefined

/** Find any page, driver or track from anywhere (Ctrl or Cmd + K). */
function Search({ close }: { close: () => void }) {
  const { pro } = usePro()
  const router = useRouter()
  const box = useRef<HTMLDialogElement>(null)
  const [q, setQ] = useState('')
  const [hot, setHot] = useState(0)
  const drivers = useApi<Driver[]>('/drivers').data, tracks = useApi<Circuit[]>('/circuits').data
  const hits = useMemo(() => {
    const s = plain(q.trim())
    const pages = (pro ? [...PRO_PAGES, ...ALL] : ALL).map(([href, name]) => ({ href, name, kind: 'Page', rank: 9e9 }))
    if (!s) return pages
    const d = (drivers ?? []).map((x) => ({ href: '/drivers/' + x.id, name: x.name, kind: x.current ? x.team?.name ?? 'Driver' : `Driver, ${x.from}–${x.to}`, rank: (x.current ? 1e6 : 0) + x.wins * 100 + x.starts }))
    const t = (tracks ?? []).map((x) => ({ href: '/tracks/' + x.id, name: x.name, kind: `Track, ${x.country}`, rank: (x.current ? 1e6 : 0) + x.races * 100, more: x.fullName + x.place + x.country }))
    return [...pages, ...d, ...t].filter((h) => plain(h.name + ' ' + ('more' in h ? h.more : '')).includes(s))
      .sort((a, b) => +plain(b.name).split(' ').some((w) => w.startsWith(s)) - +plain(a.name).split(' ').some((w) => w.startsWith(s)) || b.rank - a.rank).slice(0, 9)
  }, [q, drivers, tracks, pro])
  useEffect(() => { box.current?.showModal(); lenis?.stop(); return () => lenis?.start() }, [])
  const go = (h?: { href: string }) => { if (h) { close(); router.push(h.href) } }
  return (
    <dialog ref={box} className="find" aria-label="Search" onClose={close} onClick={(e) => e.target === box.current && close()}>
      <input autoFocus type="text" value={q} placeholder="Search drivers, tracks and pages" aria-label="Search" role="combobox" aria-expanded aria-controls="hits" aria-activedescendant={hits[hot] ? 'hit' + hot : undefined}
        onChange={(e) => { setQ(e.target.value); setHot(0) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHot(Math.min(hits.length - 1, hot + 1)) }
          if (e.key === 'ArrowUp') { e.preventDefault(); setHot(Math.max(0, hot - 1)) }
          if (e.key === 'Enter') go(hits[hot])
        }} />
      <ul id="hits" role="listbox" aria-label="Results">{hits.map((h, i) => <li key={h.href} id={'hit' + i} role="option" aria-selected={i === hot} onPointerMove={() => setHot(i)} onClick={() => go(h)}><b>{h.name}</b><small>{h.kind}</small></li>)}</ul>
      {!hits.length && <p>{drivers ? 'Nothing found. Check the spelling or try a surname.' : 'Loading drivers and tracks…'}</p>}
    </dialog>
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

export default function Shell({ children }: { children: ReactNode }) {
  const path = usePathname()
  return <ProProvider path={path}><Frame path={path}>{children}</Frame></ProProvider>
}

function Frame({ path, children }: { path: string; children: ReactNode }) {
  const router = useRouter(), { pro } = usePro()
  const main = pro ? PRO_MAIN : MAIN, rest = pro ? PRO_MORE : MORE, all = [...main, ...rest]
  const flip = (on: boolean) => { if (!on && PRO_PAGES.some(([h]) => path.startsWith(h))) router.push('/') }
  const [open, setOpen] = useState(false), [find, setFind] = useState(false), [more, setMore] = useState(false)
  const [away, setAway] = useState(false), [solid, setSolid] = useState(false)
  const burger = useRef<HTMLButtonElement>(null), nav = useRef<HTMLElement>(null), dot = useRef<HTMLElement>(null), moreBox = useRef<HTMLDivElement>(null)
  const { data: live } = useApi<{ active: boolean }>('/live', 60000)
  const here = (href: string) => path === href || path.startsWith(href + '/')

  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    lenis = new Lenis({ autoRaf: true, anchors: true })
    return () => { lenis?.destroy(); lenis = undefined }
  }, [])
  useEffect(() => {
    setOpen(false); setMore(false); setAway(false)
    lenis?.scrollTo(0, { immediate: true, force: true })
  }, [path])
  useEffect(() => {
    let last = scrollY
    const roll = () => {
      setSolid(scrollY > 40)
      if (Math.abs(scrollY - last) > 6) { setAway(scrollY > last && scrollY > 300); last = scrollY }
    }
    roll(); addEventListener('scroll', roll, { passive: true })
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setFind(true) }
      if (e.key === 'Escape') { setOpen(false); setMore(false) }
    }
    const out = (e: PointerEvent) => { if (!moreBox.current?.contains(e.target as Node)) setMore(false) }
    addEventListener('keydown', key); addEventListener('pointerdown', out)
    return () => { removeEventListener('scroll', roll); removeEventListener('keydown', key); removeEventListener('pointerdown', out) }
  }, [])
  useEffect(() => { if (open) lenis?.stop(); else lenis?.start() }, [open])

  // The marker slides to the hovered link and back to the current one.
  const mark = (el?: Element | null) => {
    const to = (el ?? nav.current?.querySelector('[aria-current=page], .in')) as HTMLElement | null
    if (!dot.current) return
    dot.current.style.opacity = to ? '1' : '0'
    if (to) { dot.current.style.width = to.offsetWidth - 20 + 'px'; dot.current.style.transform = `translateX(${to.offsetLeft + 10}px)` }
  }
  useEffect(() => {
    mark(); document.fonts?.ready.then(() => mark())
    const again = () => mark()
    addEventListener('resize', again)
    return () => removeEventListener('resize', again)
  }, [path, pro])

  return (
    <>
      <Air />
      <a className="skip" href="#main">Skip to content</a>
      <header className={'top' + (away && !open && !more ? ' away' : '') + (solid || open ? ' solid' : '')} onFocus={() => setAway(false)}>
        <Link href="/" className="logo" aria-label="Apex home"><i aria-hidden />Apex</Link>
        <nav ref={nav} className="navbar" aria-label="Main" onPointerLeave={() => mark()}>
          {main.map(([href, name]) => (
            <Link key={href} href={href} aria-current={here(href) ? 'page' : undefined} onPointerEnter={(e) => mark(e.currentTarget)}>
              {name === 'Live' && live?.active && <b className="pulse" aria-hidden />}{name}
            </Link>
          ))}
          <div className={'more-nav' + (rest.some(([h]) => here(h)) ? ' in' : '')} ref={moreBox} onPointerEnter={(e) => mark(e.currentTarget)}>
            <button aria-expanded={more} aria-controls="more" onClick={() => setMore(!more)}>More<i aria-hidden /></button>
            {more && <div id="more">{rest.map(([href, name]) => <Link key={href} href={href} aria-current={here(href) ? 'page' : undefined}>{name}</Link>)}</div>}
          </div>
          <span className="mark" ref={dot} aria-hidden />
        </nav>
        <ProSwitch onChange={flip} />
        <button className="findbtn" onClick={() => setFind(true)} aria-label="Search"><svg viewBox="0 0 20 20" width="19" aria-hidden><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 5 5" /></svg><kbd>Ctrl K</kbd></button>
        <button ref={burger} className="burger" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)}><span className="sr">{open ? 'Close menu' : 'Open menu'}</span><i /><i /></button>
      </header>
      <nav id="menu" aria-label="All pages" className={open ? 'menu open' : 'menu'} inert={!open} data-lenis-prevent>
        {all.map(([href, name], i) => <Link key={href} href={href} style={{ '--i': i } as React.CSSProperties} aria-current={here(href) ? 'page' : undefined} onClick={() => setOpen(false)}><span>{name}</span></Link>)}
        <ProSwitch onChange={flip} />
      </nav>
      {find && <Search close={() => setFind(false)} />}
      <Reminders />
      <div className="wipe" key={path} aria-hidden><i /><i /><i /></div>
      <main id="main" key={path + 'm'}>{children}</main>
      <footer>
        <div className="kerb" aria-hidden />
        <div className="foot">
          <nav aria-label="Footer">{all.map(([href, name]) => <Link key={href} href={href}>{name}</Link>)}<Link href="/credits">Photo credits</Link></nav>
          <p>Unofficial fan project, not associated with Formula 1. Data from FastF1, Jolpica, F1DB, OpenF1, ESPN, Open-Meteo and OpenStreetMap contributors.</p>
        </div>
      </footer>
    </>
  )
}
