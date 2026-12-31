'use client'
import { useEffect, useRef, useState } from 'react'
import { Link } from '../ui/Link'
import { Article, day, Driver, pct, Pick, Prediction, Race, useApi } from '../api'
import { Bar, Countdown, Letters, DriverCard, favourite, Img, Status, TrackPanel, useTitle } from '../ui/bits'
import Daily from '../ui/Daily'
import { Story } from './More'

const css = (o: Record<string, string | number>) => o as React.CSSProperties
const small = (s: string) => `${s.replace('w_880', 'w_560')} 560w, ${s} 880w`

/** The next race and the five drivers most likely to win it, one after the other. */
function Hero({ race, top }: { race: Race; top: Pick[] }) {
  const box = useRef<HTMLElement>(null), [at, setAt] = useState(0), [auto, setAuto] = useState(true)
  const five = top.slice(0, 5), d = five[at]
  useEffect(() => {
    if (!auto || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // Fetch the next picture early, so the change never shows an empty seat.
    const next = five[(at + 1) % five.length]; if (next.cutout) { const i = new Image(); i.sizes = '(max-width: 860px) 560px, 880px'; i.srcset = small(next.cutout) }
    const id = setInterval(() => { if (!document.hidden && scrollY < innerHeight / 2) setAt((at + 1) % five.length) }, 6500)
    return () => clearInterval(id)
  }, [at, auto]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // layers drift a little with the mouse
    const el = box.current!; if (!matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches) return
    let raf = 0
    const f = (e: PointerEvent) => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { el.style.setProperty('--mx', (e.clientX / innerWidth - 0.5).toFixed(3)); el.style.setProperty('--my', (e.clientY / innerHeight - 0.5).toFixed(3)) }) }
    el.addEventListener('pointermove', f, { passive: true })
    return () => { cancelAnimationFrame(raf); el.removeEventListener('pointermove', f) }
  }, [])
  return (
    <section className="hero" ref={box} style={css({ '--team': d.team.color })}>
      <div className="streaks" aria-hidden>{Array.from({ length: 9 }, (_, i) => <i key={i} style={css({ '--k': i })} />)}</div>
      {race.circuit.path && <svg className="herotrack" viewBox="-20 -20 540 540" aria-hidden><path d={race.circuit.path} /><path className="runner" pathLength={100} d={race.circuit.path} /></svg>}
      <h1 className={race.short.length > 10 ? 'long' : ''} aria-label={race.short}><Letters text={race.short} /></h1>
      <div className="starbox" key={d.id}><Img className="star" src={d.cutout} srcSet={d.cutout ? small(d.cutout) : undefined} sizes="(max-width: 860px) 560px, 880px" alt={d.name} fallback={null} eager /></div>
      <div className="hl">
        <p>Round {race.round}, {day(race.start, { day: 'numeric', month: 'long', year: 'numeric' })}</p>
        <Countdown to={race.start} />
      </div>
      <div className="hr">
        <div key={d.id} className="hwin"><p>{at ? 'Also in the fight' : 'Our favourite to win'}</p><strong>{d.name}</strong><span className="chance">{pct(d.win)}</span></div>
        <Link className="slant" href="/predictions">See the full prediction</Link>
      </div>
      <div className="contenders" role="group" aria-label="Drivers most likely to win">{five.map((x, i) => (
        <button key={x.id} aria-pressed={i === at} className={auto && i === at ? 'timed' : ''} style={css({ '--team': x.team.color })} onClick={() => { setAuto(false); setAt(i) }} aria-label={`${x.name}, ${pct(x.win)}`}><b>{x.code}</b><span>{pct(x.win)}</span></button>))}</div>
    </section>
  )
}

const TRACE = 'M0 34 C20 30 34 12 60 10 S92 8 98 58 S120 70 136 40 S176 12 206 12 S236 14 242 50 S262 54 280 30 S320 10 350 9 S372 12 378 62 S400 72 420 44 S460 14 500 12'

export default function Home() {
  useTitle('F1 predictions and live timing')
  const p = useApi<Prediction>('/prediction')
  const next = useApi<Race>('/next-race')
  const cal = useApi<{ races: Race[] }>(next.data ? `/calendar/${next.data.year}` : null)
  const drivers = useApi<Driver[]>('/drivers')
  const news = useApi<{ items: Article[] }>('/news')
  const [i, setI] = useState<number | null>(null)

  if (!p.data) return <div className="pagehead homewait"><Status error={p.error} what="the next race" /></div>
  const { race } = p.data
  const top = favourite(p.data.drivers)
  const fav = top[0]
  const races = cal.data?.races
  const at = i ?? Math.max(0, races?.findIndex((r) => r.round === race.round) ?? 0)

  return (
    <>
      <Hero race={race} top={top} />
      <div className="ticker" aria-hidden><div>{[0, 1].map((k) => <span key={k}>{top.map((d) => <i key={d.id} style={css({ '--team': d.team.color })}><b>{d.code}</b>{pct(d.win)}</i>)}</span>)}</div></div>

      <section className="wrap band bento" aria-label="What you can do here">
        <Link href={`/tracks/${race.circuit.id}#fly`} className="b-fly"><img src="/world/fly.webp" alt="" width={1600} height={900} loading="lazy" decoding="async" /><div><h2>Ride above a lap of {race.short}</h2><p>Follow a real qualifying lap from the helicopter, with speed, gears and pedals from the car.</p><span className="slant">Fly a lap</span></div></Link>
        <Link href="/live" className="b-live"><h3>Live timing</h3><p>Gaps, tyres and win chances while the race runs. Replays when it doesn't.</p><ol className="minitower" aria-hidden>{top.slice(0, 5).map((d, k) => <li key={d.id} style={css({ '--team': d.team.color, '--k': k })}><b>{k + 1}</b>{d.code}<i /></li>)}</ol></Link>
        <Link href="/telemetry" className="b-tel"><h3>Telemetry</h3><p>Put any two laps since 2023 side by side.</p><svg viewBox="0 0 500 80" preserveAspectRatio="none" aria-hidden><path d={TRACE} /><path d={TRACE} className="two" pathLength={100} /></svg></Link>
        <Link href="/car-lab" className="b-lab"><h3>Car lab</h3><p>More wing or more power? Change the car and time it.</p><span className="dials" aria-hidden>{[72, 40, 88, 55].map((v, k) => <i key={k} style={css({ '--v': v / 100, '--k': k })} />)}</span></Link>
        <Link href="/what-if" className="b-what"><h3>What if</h3><p>Change one result in any season since 1991 and see who becomes champion.</p><span className="swapper" aria-hidden>{['P1', 'P2', 'P3'].map((x, k) => <i key={x} style={css({ '--k': k })}>{x}</i>)}</span></Link>
        <Link href="/compare" className="b-comp"><h3>Compare</h3><p>Two careers, every number, head to head.</p><span className="duo" aria-hidden>{top.slice(0, 2).map((d) => <i key={d.id} style={css({ '--team': d.team.color })}>{d.code}</i>)}</span></Link>
      </section>

      <section className="chalk">
        <div className="wrap split">
          <div>
            <h2>Who wins in {race.circuit.place}?</h2>
            <p>The model starts from recent form: points from the latest races, with the newest counting most. It adds qualifying pace, the car, the track and the chance of rain, then plays the race out 20,000 times.
              {p.data.opener && ' This is a season opener, so all of that form comes from last year.'}</p>
            <div className="controls"><Link className="slant" href="/play">Beat the model</Link><Link className="mini" href="/predictions">How the prediction works</Link></div>
          </div>
          <ol className="odds">
            {top.slice(0, 6).map((d) => (
              <li key={d.id}><Link href={`/drivers/${d.id}`}><span>{d.last}</span><Bar v={d.win} max={fav.win} color={d.team.color} /><b>{pct(d.win)}</b></Link></li>
            ))}
          </ol>
        </div>
      </section>

      <section className="wrap band"><Daily /></section>

      <section className="wrap band">
        <div className="bandhead"><h2>The {race.year} tracks</h2><Link className="mini" href="/calendar">Full calendar</Link></div>
        {races ? <TrackPanel c={races[at].circuit} race={races[at]} list={races.map((r) => r.circuit)} onPick={setI} /> : <Status error={cal.error} what="the calendar" />}
      </section>

      <section className="band">
        <div className="wrap bandhead"><h2>The grid</h2><Link className="mini" href="/drivers">Every driver since 1950</Link></div>
        <div className="rail" tabIndex={0} aria-label="Current drivers, scrolls sideways">
          {drivers.data ? top.map((t) => drivers.data!.find((d) => d.id === t.id)).filter((d): d is Driver => !!d).map((d) => <DriverCard key={d.id} d={d} />)
            : <Status error={drivers.error} what="drivers" />}
        </div>
      </section>

      <section className="chalk">
        <div className="wrap">
          <div className="bandhead"><h2>Latest news</h2><Link className="mini" href="/news">All news</Link></div>
          {news.data ? <div className="stories">{news.data.items.filter((a) => a.image).slice(0, 3).map((a) => <Story key={a.link} a={a} />)}</div>
            : <Status error={news.error} what="news" />}
        </div>
      </section>
    </>
  )
}
