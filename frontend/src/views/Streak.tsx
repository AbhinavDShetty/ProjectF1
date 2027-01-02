'use client'
import { useState } from 'react'
import { Flame, Streak, today, useAccount } from '../ui/Account'
import { Status, useTitle } from '../ui/bits'
import Daily from '../ui/Daily'
import { Link } from '../ui/Link'

const date = (d: number) => new Date(d * 864e5), num = (y: number, m: number, d: number) => Date.UTC(y, m, d) / 864e5
const long = (d: number) => date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const said = (v: number | undefined) => (v === 1 ? 'right' : v === 0 ? 'wrong' : 'not played')

/** One month at a time. Days in a row join up into one strip. */
function Month({ streak, now }: { streak: Streak; now: number }) {
  const t = date(now), [back, setBack] = useState(0)
  const first = num(t.getUTCFullYear(), t.getUTCMonth() - back, 1), m = date(first), size = num(m.getUTCFullYear(), m.getUTCMonth() + 1, 1) - first, lead = (m.getUTCDay() + 6) % 7
  const by = new Map(streak.days), oldest = streak.days[0]?.[0] ?? now, hits = Array.from({ length: size }, (_, i) => by.get(first + i)).filter((v) => v === 1).length
  return (
    <div className="month">
      <header><h2>{m.toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' })} <i>{m.getUTCFullYear()}</i></h2>
        <div><button className="mini" disabled={first <= oldest} onClick={() => setBack(back + 1)} aria-label="Earlier month">←</button><button className="mini" disabled={!back} onClick={() => setBack(back - 1)} aria-label="Later month">→</button></div></header>
      <div className="mdays" aria-hidden>{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <span key={d}>{d}</span>)}</div>
      <ol key={first}>{Array.from({ length: size }, (_, i) => {
        const d = first + i, v = by.get(d), col = (lead + i) % 7
        const cls = [v === 1 ? 'hit' : v === 0 ? 'miss' : '', d === now ? 'now' : '', d > now ? 'later' : '', v === 1 && by.get(d - 1) === 1 && col > 0 && i > 0 ? 'from' : '', v === 1 && by.get(d + 1) === 1 && col < 6 && i < size - 1 ? 'on' : ''].filter(Boolean).join(' ')
        return <li key={d} className={cls} style={i ? undefined : { gridColumnStart: lead + 1 }} aria-label={`${long(d)}${d > now ? '' : ': ' + said(v)}`}>{v === 1 && <Flame lit />}<b>{i + 1}</b></li>
      })}</ol>
      <p>{hits} {hits === 1 ? 'day' : 'days'} right this month</p>
    </div>
  )
}

/** The last year, one square a day, a column a week. */
function Year({ streak, now }: { streak: Streak; now: number }) {
  const by = new Map(streak.days), start = now - 364 - ((date(now - 364).getUTCDay() + 6) % 7), weeks = Math.ceil((now - start + 1) / 7), hits = streak.days.filter(([d, v]) => v && d >= start).length
  return (
    <div className="year">
      <h2>The last year</h2><p>{hits} right {hits === 1 ? 'answer' : 'answers'} in the last 12 months</p>
      <div className="scroll" ref={(e) => { if (e) e.scrollLeft = e.scrollWidth }}><div className="ymap" role="img" aria-label={`${hits} right answers in the last 12 months`} style={{ gridTemplateColumns: `repeat(${weeks}, minmax(13px, 1fr))` }}>
        {Array.from({ length: weeks }, (_, w) => { const d = date(start + w * 7), p = date(start + w * 7 - 7); return <small key={'m' + w} style={{ gridArea: `1 / ${w + 1}` }}>{w > 0 && w < weeks - 2 && d.getUTCMonth() !== p.getUTCMonth() ? d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }) : ''}</small> })}
        {Array.from({ length: now - start + 1 }, (_, i) => { const d = start + i, v = by.get(d); return <i key={d} className={v === 1 ? 'hit' : v === 0 ? 'miss' : ''} style={{ gridArea: `${(i % 7) + 2} / ${Math.floor(i / 7) + 1}` }} title={`${long(d)}: ${said(v)}`} /> })}
      </div></div>
      <p className="ykey"><span><i className="hit" /> Right</span><span><i className="miss" /> Wrong</span><span><i /> Not played</span></p>
    </div>
  )
}

export default function StreakPage() {
  const { ready, user, streak } = useAccount()
  useTitle('Your streak')
  if (!ready || !streak) return <div className="pagehead"><Status what="your streak" /></div>
  const now = today(), did = streak.days.some(([d]) => d === now), n = streak.current
  return (
    <div className="wrap streakpage">
      <div className="streaktop">
        <div className="streaknow">
          <Flame lit={n > 0} />
          <h1><b>{n}</b> <span>day streak</span></h1>
          <p>{did ? (n ? 'Today is done. Come back tomorrow for the next track.' : "Today's answer was wrong. Start again tomorrow.") : n ? `Name today's track before midnight to make it ${n + 1}.` : "Name today's track to light the flame."}</p>
          <dl><div><dt>Longest</dt><dd>{streak.best}</dd></div><div><dt>Right answers</dt><dd>{streak.right}</dd></div><div><dt>Played</dt><dd>{streak.played}</dd></div></dl>
          {user ? <div className="whoami"><p><b>{user.name}</b><span>{user.email}</span></p><Link className="mini" href="/account">Your account</Link></div>
            : <div className="whoami"><p><b>Only on this browser</b><span>Sign in to keep your streak safe on every device.</span></p><Link className="slant" href="/login?next=/streak">Sign in</Link></div>}
        </div>
        <Month streak={streak} now={now} />
      </div>
      <Daily />
      <Year streak={streak} now={now} />
    </div>
  )
}
