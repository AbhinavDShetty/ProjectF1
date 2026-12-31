'use client'
import { useState } from 'react'
import { Link } from '../ui/Link'
import { Article, day, Driver, pct, Prediction, Race, useApi } from '../api'
import { Bar, Countdown, Letters, DriverCard, favourite, Img, Status, TrackPanel, useTitle } from '../ui/bits'
import { Story } from './More'

export default function Home() {
  useTitle('F1 predictions and live timing')
  const p = useApi<Prediction>('/prediction')
  const next = useApi<Race>('/next-race')
  const cal = useApi<{ races: Race[] }>(next.data ? `/calendar/${next.data.year}` : null)
  const drivers = useApi<Driver[]>('/drivers')
  const news = useApi<{ items: Article[] }>('/news')
  const [i, setI] = useState<number | null>(null)

  if (!p.data) return <div className="pagehead"><Status error={p.error} what="the next race" /></div>
  const { race } = p.data
  const top = favourite(p.data.drivers)
  const fav = top[0]
  const races = cal.data?.races
  const at = i ?? Math.max(0, races?.findIndex((r) => r.round === race.round) ?? 0)

  return (
    <>
      <section className="hero" style={{ '--team': fav.team.color } as React.CSSProperties}>
        <h1 className={race.short.length > 10 ? 'long' : ''} aria-label={race.short}><Letters text={race.short} /></h1>
        <Img className="star" src={fav.cutout} alt={fav.name} fallback={null} eager />
        <div className="hl">
          <p>Round {race.round}, {day(race.start, { day: 'numeric', month: 'long', year: 'numeric' })}</p>
          <Countdown to={race.start} />
        </div>
        <div className="hr">
          <p>Our favourite to win</p>
          <strong>{fav.name}</strong>
          <span className="chance">{pct(fav.win)}</span>
          <Link className="slant" href="/predictions">See the full prediction</Link>
        </div>
      </section>
      <div className="ticker" aria-hidden><div>{[0, 1].map((k) => <span key={k}>{top.map((d) => <i key={d.id} style={{ '--team': d.team.color } as React.CSSProperties}><b>{d.code}</b>{pct(d.win)}</i>)}</span>)}</div></div>

      <section className="chalk">
        <div className="wrap split">
          <div>
            <h2>Who wins in {race.circuit.place}?</h2>
            <p>The model starts from recent form: points from the latest races, with the newest counting most. It adds qualifying pace, the car, the track and the chance of rain, then plays the race out 20,000 times.
              {p.data.opener && ' This is a season opener, so all of that form comes from last year.'}</p>
            <Link className="mini" href="/predictions">How the prediction works</Link>
          </div>
          <ol className="odds">
            {top.slice(0, 6).map((d) => (
              <li key={d.id}><Link href={`/drivers/${d.id}`}><span>{d.last}</span><Bar v={d.win} max={fav.win} color={d.team.color} /><b>{pct(d.win)}</b></Link></li>
            ))}
          </ol>
        </div>
      </section>

      <section className="wrap band">
        <div className="bandhead"><h2>The {race.year} tracks</h2><Link className="mini" href="/calendar">Full calendar</Link></div>
        {races ? <TrackPanel c={races[at].circuit} race={races[at]} list={races.map((r) => r.circuit)} onPick={setI} /> : <Status error={cal.error} what="the calendar" />}
      </section>

      <section className="wrap games">
        <Link href="/play"><h2>Beat the model</h2><p>Pick the podium for {race.short} and see if you can outscore it over the season.</p><span className="slant">Make your picks</span></Link>
        <Link href="/what-if"><h2>What if</h2><p>Change one result in any season since 1991 and see who becomes champion.</p><span className="slant">Rewrite a season</span></Link>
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
