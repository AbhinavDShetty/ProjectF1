'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import { Link } from '../ui/Link'
import { Circuit, day, lapTime, ordinal, pct, Photo, Race, useApi } from '../api'
import Select from '../ui/Select'
import Plot, { Series } from '../ui/Plot'
import { LapFile } from '../lib/lap'
import { read } from '../lib/tel'
import { usePrints } from './Tech'
import { Count, Credit, Flag, Img, Outline, PageHead, Status, TrackPanel, useTitle } from '../ui/bits'

/** Calendar download, subscription and browser reminders. */
function Alerts({ year }: { year: number }) {
  const [open, setOpen] = useState(false)
  const [what, setWhat] = useState<'race' | 'main' | 'all'>('main')
  const [lead, setLead] = useState(30)
  const [on, setOn] = useState(false), [msg, setMsg] = useState(''), [copied, setCopied] = useState(false)
  useEffect(() => { setOn('Notification' in window && Notification.permission === 'granted' && localStorage.getItem('apex-remind') === '1') }, [])
  const path = `/api/feed/${year}.ics?sessions=${what}&alarm=${lead}`
  const flip = async () => {
    setMsg('')
    if (!on) {
      if (!('Notification' in window)) return setMsg('This browser cannot show notifications.')
      if ((await Notification.requestPermission()) !== 'granted') return setMsg('Notifications are blocked. Allow them for this site in your browser settings.')
    }
    localStorage.setItem('apex-remind', on ? '0' : '1')
    dispatchEvent(new Event('apex-remind'))
    setOn(!on)
  }
  return (
    <div className="alerts">
      <button className="slant" aria-expanded={open} onClick={() => setOpen(!open)}>Race alerts</button>
      {open && (
        <div className="alertbox">
          <div>
            <h3>Add to your calendar</h3>
            <div className="controls">
              <Select label="Sessions" value={what} onChange={setWhat} options={[{ value: 'race', label: 'Races only' }, { value: 'main', label: 'Races, sprints and qualifying' }, { value: 'all', label: 'Every session' }]} />
              <Select label="Remind me" value={lead} onChange={setLead} options={[{ value: 10, label: '10 minutes before' }, { value: 30, label: '30 minutes before' }, { value: 60, label: '1 hour before' }, { value: 1440, label: '1 day before' }, { value: 0, label: 'Never' }]} />
            </div>
            <div className="controls">
              <a className="slant" href={path} download={`f1-${year}.ics`}>Download calendar</a>
              <button className="mini" onClick={() => navigator.clipboard.writeText(location.origin + path).then(() => setCopied(true), () => setMsg('Could not copy. Right-click the download button to copy its link.'))}>{copied ? 'Link copied' : 'Copy subscription link'}</button>
            </div>
            <p className="note">A subscription keeps itself up to date. Google Calendar ignores reminders in subscriptions, so set your own there or import the download.</p>
          </div>
          <div>
            <h3>Browser reminders</h3>
            <button className="mini" aria-pressed={on} onClick={flip}>{on ? 'Turn off' : 'Turn on'}</button>
            <p className="note" role="status">{msg || (on ? 'On. You will be told 15 minutes before each session while this site is open in a tab.' : 'A notification 15 minutes before each session, while this site is open in a tab.')}</p>
          </div>
        </div>
      )}
    </div>
  )
}

export function Calendar() {
  const next = useApi<Race>('/next-race')
  const [pick, setPick] = useState<number | null>(null)
  const year = pick ?? next.data?.year
  const { data, error } = useApi<{ years: number[]; races: Race[] }>(year ? `/calendar/${year}` : null)
  const [sel, setSel] = useState<number | null>(null), list = useRef<HTMLOListElement>(null)
  const races = data?.races ?? [], next1 = races.findIndex((r) => !r.done)
  // Bring the opened race to the top: one above it may just have closed.
  useEffect(() => { if (sel != null) list.current?.children[sel]?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }) }, [sel])
  return (
    <>
      <PageHead title={`${year ?? ''} calendar`}>
        <div className="tabs" role="group" aria-label="Season">{data?.years.map((y) => <button key={y} aria-pressed={y === year} onClick={() => { setPick(y); setSel(null) }}>{y}</button>)}</div>
        {data && <Alerts year={year!} />}
      </PageHead>
      <div className="wrap">
        {!races.length ? <Status error={error ?? next.error} what="the calendar" /> : (
          <ol className="rows" ref={list}>
            {races.map((x, n) => (
              <li key={x.round} className={(x.done ? 'done' : '') + (n === sel ? ' sel' : '') + (n === next1 ? ' upnext' : '')}>
                <button aria-expanded={n === sel} aria-controls={`race-${x.round}`} onClick={() => setSel(n === sel ? null : n)}>
                  <span className="rn">{String(x.round).padStart(2, '0')}</span>
                  <span className="rt">{x.short} <Flag cc={x.circuit.cc} name={x.circuit.country} />{x.sprint && <small>Sprint</small>}{n === next1 && <small>Next race</small>}</span>
                  <span className="rd">{day(x.start)}</span>
                  <span className="rw">{x.winner ? <><i className="chip" style={{ background: x.winner.color }} />{x.winner.name}</> : x.circuit.name}</span>
                  <i className="chev" aria-hidden />
                </button>
                {n === sel && <div className="opened" id={`race-${x.round}`}>
                  <TrackPanel c={x.circuit} race={x} list={races.map((r) => r.circuit)} races={races} onPick={setSel} />
                  <div className="sessions"><h2>{x.name}</h2>
                    <ul>{x.sessions.map((s) => <li key={s.name}><span>{s.name}</span><b>{day(s.start, { weekday: 'short', day: 'numeric', month: 'short' })}, {new Date(s.start).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</b></li>)}</ul>
                    <p className="note">Times are in your time zone.</p>
                  </div>
                </div>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </>
  )
}

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** Every track with a photo. Past ones without a photo only show up when searched for. */
export function Tracks() {
  const { data, error } = useApi<Circuit[]>('/circuits')
  const [tab, setTab] = useState<'current' | 'past'>('current')
  const [q, setQ] = useState('')
  const [hot, setHot] = useState<string | null>(null)
  const [land, setLand] = useState('')
  const [sort, setSort] = useState<'races' | 'name' | 'length' | 'new'>('races')
  const { data: next, error: noNext } = useApi<Race>('/next-race')
  const list = useMemo(() => (data ?? [])
    .filter((c) => (q.trim() ? true : (c.photo || c.current) && c.current === (tab === 'current')))
    .filter((c) => !land || c.country === land)
    .filter((c) => plain([c.name, c.fullName, c.place, c.country].join(' ')).includes(plain(q.trim())))
    .sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : sort === 'length' ? b.length - a.length : sort === 'new' ? (b.first ?? 9999) - (a.first ?? 9999) : b.races - a.races)), [data, tab, q, land, sort])
  const lands = [...new Set((data ?? []).filter((x) => x.current === (tab === 'current') && (x.photo || x.current)).map((x) => x.country))].sort()
  const c = list.find((x) => x.id === hot) ?? list.find((x) => x.id === next?.circuit.id) ?? list[0]
  const n = data?.filter((x) => x.current).length ?? 0, past = data?.filter((x) => !x.current && x.photo).length ?? 0
  return (
    <>
      {c && (next || noNext) && <div className="wrap"><TrackPanel c={c} list={list} onPick={(i) => setHot(list[i].id)} lead open /></div>}
      <PageHead title="Tracks">
        <p>Every circuit that has held a World Championship race since 1950.</p>
        <div className="controls">
          <div className="tabs" role="group" aria-label="Which tracks">
            <button aria-pressed={!q && tab === 'current'} onClick={() => { setTab('current'); setQ(''); setLand('') }}>Current ({n})</button>
            <button aria-pressed={!q && tab === 'past'} onClick={() => { setTab('past'); setQ(''); setLand('') }}>Past ({past})</button>
          </div>
          <Select label="Country" value={land} onChange={setLand} options={[{ value: '', label: 'Any' }, ...lands.map((l) => ({ value: l, label: l }))]} />
          <Select label="Sort by" value={sort} onChange={setSort} options={[{ value: 'races', label: 'Most races' }, { value: 'name', label: 'Name' }, { value: 'length', label: 'Longest lap' }, { value: 'new', label: 'Newest' }]} />
          <label>Search <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Monza, Japan…" /></label>
        </div>
      </PageHead>
      <div className="wrap">
        {!data ? <Status error={error} what="tracks" /> : !c ? <p className="status">No track matches those filters.</p> : <>
          <ul className="tgrid">
            {list.map((x) => (
              <li key={x.id}>
                <Link href={`/tracks/${x.id}`} className="tcard">
                  <div className="pic"><Img src={x.photo?.src} alt="" fallback={<span className="nophoto" />} /><Outline path={x.path} /></div>
                  <strong>{x.name}</strong>
                  <span><Flag cc={x.cc} name={x.country} /> {x.races ? `${x.races} ${x.races > 1 ? 'races' : 'race'}, ${x.first === x.last ? x.first : `${x.first}–${x.last}`}` : 'First race to come'}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>}
      </div>
    </>
  )
}

type Shot = Photo & { w: number; h: number; year?: number; about?: string }
type Best = { id: string; name: string; n: number }
type Detail = Circuit & {
  winners: { year: number; round: number; gp: string; driver: string; name: string; team: string; time: string | null; grid: number | null }[]
  record: { time: string; name: string; driver: string; year: number } | null
  kings: { driver: string; name: string; wins: number }[]; poleWins: number | null
  teams: Best[]; poles: Best[]; gallery: Shot[]; next: Race | null
  layouts: { id: string; a: number; b: number; n: number; length: number; turns: number }[]
  latest: { year: number; gp: string; laps: number; distance: number; top: { pos: number; driver: string; name: string; team: string; color: string; time: string | null; gap: string | null; grid: string | null; points: number | null }[] } | null
  furthest: { year: number; driver: string; name: string; grid: number } | null
}

/** Wikimedia serves fixed widths; small screens and small tiles get small files. */
const sizes = (p: Shot) => (p.src.includes('/1280px-') ? [500, 960, 1280].map((w) => `${p.src.replace('/1280px-', `/${w}px-`)} ${w}w`).join(', ') : undefined)

/** Photos of the circuit. Any of them opens large, with arrow keys to move through the set. */
function Gallery({ shots, name }: { shots: Shot[]; name: string }) {
  const [at, setAt] = useState<number | null>(null), box = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (at != null && !box.current?.open) box.current?.showModal() }, [at])
  const [gone, setGone] = useState<string[]>([]) // photos that no longer load
  const go = (d: number) => setAt((i) => ((i ?? 0) + d + shots.length) % shots.length), p = at == null ? null : shots[at]
  const alt = (x: Shot, i: number) => `${name}${x.year ? ` in ${x.year}` : ''}, photo ${i + 1} of ${shots.length}`
  return (
    <section className="band" id="photos">
      <h2>Photos</h2>
      <ul className={'shots n' + Math.min(7, shots.length)}>{shots.map((x, i) => gone.includes(x.src) ? null : (
        <li key={x.page}><button onClick={() => setAt(i)} aria-label={`Enlarge: ${alt(x, i)}`}><img src={x.src} srcSet={sizes(x)} sizes={i ? '(max-width: 720px) 50vw, 33vw' : '100vw'} alt={alt(x, i)} width={x.w} height={x.h} loading="lazy" onError={() => setGone((g) => [...g, x.src])} /></button><p>{x.year ? <b>{x.year}</b> : null}<Credit p={x} /></p></li>
      ))}</ul>
      <dialog ref={box} className="viewer" aria-label={`${name} photos`} onClose={() => setAt(null)} onClick={(e) => { if (e.target === box.current) box.current?.close() }}
        onKeyDown={(e) => { if (e.key === 'ArrowRight') go(1); if (e.key === 'ArrowLeft') go(-1) }}>
        {p && <><img src={p.src} alt={alt(p, at!)} /><div><p>{p.year ? <b>{p.year}</b> : null}<Credit p={p} /></p><button className="mini" onClick={() => go(-1)}>Previous</button><button className="mini" onClick={() => go(1)}>Next</button><button className="slant" onClick={() => box.current?.close()}>Close</button></div></>}
      </dialog>
    </section>
  )
}

const Kings = ({ title, list, to }: { title: string; list: Best[]; to?: string }) => <div><h2>{title}</h2><ol className="kings">{list.map((k) => <li key={k.id}>{to ? <Link href={to + k.id}>{k.name}</Link> : <span>{k.name}</span>}<b>{k.n}</b></li>)}</ol></div>

/** The measured lap behind the 3D view, and how the track ranks. */
function LapData({ id }: { id: string }) {
  const [lap, setLap] = useState<LapFile['lap']>(null), [cur, setCur] = useState<number | null>(null), all = usePrints().data
  useEffect(() => { let on = true; setLap(null); fetch(`/laps/${id}.json`).then((r) => r.json()).then((d: LapFile) => on && setLap(d.lap), () => {}); return () => { on = false } }, [id])
  const me = all?.find((p) => p.id === id)
  if (!lap || !me) return null
  const one = (col: number[]): Series[] => [{ id: lap.code, color: lap.color, pts: lap.s.map((s, i) => [s, col[i]]) }], x: [number, number] = [0, lap.s.at(-1)!]
  const rank = (k: 'avg' | 'full' | 'stop' | 'caught') => `${1 + all!.filter((p) => p[k] > me[k]).length} of ${all!.length} tracks`
  const p = { x, cursor: cur, onCursor: setCur }, tip = (col: number[], u = '', hold = false) => (d: number) => `${Math.round(d)} m: ${Math.round(read(lap.s, col, d, hold))}${u}`
  return (
    <section className="band">
      <h2>Lap data</h2>
      <p className="lede">{lap.name}, {lap.team}, {lapTime(lap.time)} in {lap.year} {lap.session.toLowerCase()}.</p>
      <dl className="stats four">
        <div><dt>Average speed</dt><dd>{me.avg.toFixed(0)}</dd><p>km/h, {rank('avg')}</p></div>
        <div><dt>Full throttle</dt><dd>{pct(me.full)}</dd><p>of the lap, {rank('full')}</p></div>
        <div><dt>Hardest stop</dt><dd>{me.stop.toFixed(1)}</dd><p>g, {rank('stop')}</p></div>
        <div><dt>Energy to harvest</dt><dd>{me.caught.toFixed(1)}</dd><p>MJ under braking, {rank('caught')}</p></div>
      </dl>
      <Plot {...p} title="Speed, km/h" series={one(lap.v)} y={[40, 360]} height={230} tip={tip(lap.v)} />
      <Plot {...p} title="Throttle, %" series={one(lap.thr)} y={[0, 100]} height={90} yTicks={2} tip={tip(lap.thr, '%')} />
      <Plot {...p} title="Gear" series={one(lap.gear)} y={[1, 8]} height={110} yTicks={7} step fmtX={(v) => v + ' m'} tip={tip(lap.gear, '', true)} />
      <p><Link className="slant" href={`/car-lab?track=${id}`}>Try a different car</Link></p>
    </section>
  )
}

/** Metres between the lowest and highest point of the lap, from the 3D model's own data. */
function useClimb(id?: string) {
  const [v, setV] = useState<number | null>(null)
  useEffect(() => { if (!id) return; let on = true; setV(null); fetch(`/scenes/${id}.json`).then((r) => (r.ok ? r.json() : null)).then((d) => on && d && setV(d.climb), () => {}); return () => { on = false } }, [id])
  return v
}

export function TrackPage() {
  const { id } = useParams()
  const { data: c, error } = useApi<Detail>(`/circuits/${id}`)
  const [all, setAll] = useState(false)
  useTitle(c?.name ?? 'Track')
  const climb = useClimb(c?.id)
  if (!c) return <div className="pagehead"><Status error={error} what="this track" /></div>
  const kind = { RACE: 'Permanent circuit', STREET: 'Street circuit', ROAD: 'Public roads' }[c.type] ?? c.type, old = c.layouts.length > 1
  const nums: [string, number, number, string][] = [['Races held', c.races, 0, ''], ['Lap length', c.length, 3, 'km'], ['Turns', c.turns, 0, '']]
  if (c.latest) nums.push(['Race laps', c.latest.laps, 0, ''], ['Race distance', c.latest.distance, 0, 'km'])
  if (climb != null) nums.push(['Height difference', climb, 0, 'm'])
  return (
    <>
      <div className="wrap"><TrackPanel c={c} lead /></div>
      <div className="kerb" aria-hidden />
      <section className="chalk"><dl className="wrap statline">{nums.map(([k, v, d, u]) => <div key={k}><dt>{k}</dt><dd>{d ? v.toFixed(d) : <Count to={Math.round(v)} />}{u && <i>{u}</i>}</dd></div>)}</dl></section>
      <div className="wrap band">
        {c.gallery.length > 0 ? <Gallery shots={c.gallery} name={c.fullName} />
          : c.photo && <figure className="tphoto band"><Img src={c.photo.src} alt={c.fullName} fallback={<span className="nophoto" />} /><figcaption><b>{c.fullName}</b><Credit p={c.photo} /></figcaption></figure>}
        <section className="split band">
          <div>
            <h2>The circuit</h2>
            <dl className="sheet">
              <div><dt>Full name</dt><dd>{c.fullName}</dd></div>
              <div><dt>Place</dt><dd><Flag cc={c.cc} name={c.country} /> {c.place}, {c.country}</dd></div>
              <div><dt>Kind</dt><dd>{kind}</dd></div>
              <div><dt>Direction</dt><dd>{c.direction === 'CLOCKWISE' ? 'Clockwise' : 'Anti-clockwise'}</dd></div>
              {c.first && <div><dt>Years raced</dt><dd>{c.first === c.last ? c.first : `${c.first} to ${c.last}`}</dd></div>}
              {c.next && <div><dt>Next race</dt><dd>{c.next.name}, {day(c.next.start, { day: 'numeric', month: 'long', year: 'numeric' })}</dd></div>}
            </dl>
          </div>
          {c.races > 0 && <dl className="stats">
            {c.record && <div><dt>Fastest race lap, latest layout</dt><dd>{c.record.time}</dd><p><Link href={`/drivers/${c.record.driver}`}>{c.record.name}</Link>, {c.record.year}</p></div>}
            {c.poleWins != null && <div><dt>Races won from pole</dt><dd>{pct(c.poleWins)}</dd></div>}
            {c.furthest && c.furthest.grid > 1 && <div><dt>Furthest back a winner started</dt><dd>{ordinal(c.furthest.grid)}</dd><p><Link href={`/drivers/${c.furthest.driver}`}>{c.furthest.name}</Link>, {c.furthest.year}</p></div>}
          </dl>}
        </section>
        <LapData id={c.id} />
        {c.next && <section className="sessions band"><h2>{c.next.name} {c.next.year}</h2>
          <ul>{c.next.sessions.map((x) => <li key={x.name}><span>{x.name}</span><b>{day(x.start, { weekday: 'short', day: 'numeric', month: 'short' })}, {new Date(x.start).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</b></li>)}</ul>
          <p className="note">Times are in your time zone.</p></section>}
        {c.races > 0 && <section className="split three band">
          <Kings title="Most wins" list={c.kings.map((k) => ({ id: k.driver, name: k.name, n: k.wins }))} to="/drivers/" />
          <Kings title="Most poles" list={c.poles} to="/drivers/" />
          <Kings title="Winning teams" list={c.teams} />
        </section>}
        {c.latest && <section className="band"><h2>{c.latest.gp} {c.latest.year}</h2>
          <div className="scroll"><table className="ptable">
            <thead><tr><th>Finished</th><th>Driver</th><th>Team</th><th>Started</th><th>Time</th><th>Points</th></tr></thead>
            <tbody>{c.latest.top.map((x) => <tr key={x.driver}><th scope="row">{x.pos}</th><td><Link href={`/drivers/${x.driver}`}>{x.name}</Link></td><td><i className="chip" style={{ background: x.color }} />{x.team}</td><td>{x.grid ? (/^\d+$/.test(x.grid) ? 'P' + x.grid : 'Pit lane') : '–'}</td><td>{x.pos === 1 ? x.time : x.gap ?? '–'}</td><td>{x.points ?? 0}</td></tr>)}</tbody>
          </table></div></section>}
        {old && <section className="band"><h2>How the track changed</h2>
          <div className="scroll"><table className="ptable">
            <thead><tr><th>Raced</th><th>Lap length</th><th>Turns</th><th>Races</th></tr></thead>
            <tbody>{c.layouts.map((l) => <tr key={l.id}><th scope="row">{l.a === l.b ? l.a : `${l.a} to ${l.b}`}</th><td>{l.length.toFixed(3)} km</td><td>{l.turns}</td><td>{l.n}</td></tr>)}</tbody>
          </table></div></section>}
        {c.races > 0 ? <>
          <h2>Every winner</h2>
          <div className="scroll"><table className="ptable">
            <thead><tr><th>Year</th><th>Race</th><th>Winner</th><th>Team</th><th>Started</th><th>Time</th></tr></thead>
            <tbody>{(all ? c.winners : c.winners.slice(0, 12)).map((w) => (
              <tr key={w.year + '-' + w.round + w.driver}><th scope="row">{w.year}</th><td>{w.gp}</td><td><Link href={`/drivers/${w.driver}`}>{w.name}</Link></td><td>{w.team}</td><td>{w.grid ? 'P' + w.grid : '–'}</td><td>{w.time ?? '–'}</td></tr>
            ))}</tbody>
          </table></div>
          {!all && c.winners.length > 12 && <button className="slant" onClick={() => setAll(true)}>Show all {c.winners.length}</button>}
        </> : <p className="lede">Formula 1 has not raced here yet.</p>}
      </div>
    </>
  )
}
