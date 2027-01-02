'use client'
import { useEffect, useState } from 'react'
import { get } from '../api'
import { Flame, post, Streak, today, useAccount } from './Account'
import { Link } from './Link'

type Question = { day: number; path: string; options: { id: string; name: string }[]; pick: string | null; answer: string | null }

/** The last seven days as a row of flames. */
export function Week({ streak, now }: { streak: Streak | null; now: number }) {
  const by = new Map(streak?.days)
  return <ol className="week" aria-label="The last seven days">{Array.from({ length: 7 }, (_, i) => now - 6 + i).map((d) => {
    const v = by.get(d), name = new Date(d * 864e5).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })
    return <li key={d} className={(v === 1 ? 'hit' : v === 0 ? 'miss' : '') + (d === now ? ' now' : '')}><span className="sr">{name}: {v === 1 ? 'right' : v === 0 ? 'wrong' : d === now ? 'not answered yet' : 'not played'}</span><Flame lit={v === 1} /><small aria-hidden>{d === now ? 'Today' : name.slice(0, 3)}</small></li>
  })}</ol>
}

/** One track outline a day to name, the same for everyone. Streaks are kept in the account, or in this browser for guests. */
export default function Daily() {
  const { ready, user, streak, guestDay, answered } = useAccount()
  const [q, setQ] = useState<Question | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState<string | null>(null), [now, setNow] = useState<number | null>(null)
  const name = user?.name
  useEffect(() => {
    if (!ready) return
    let on = true
    const day = today(); setNow(day); setErr('')
    get<Question>(`/daily?day=${day}`).then((x) => on && setQ(x), (e: Error) => on && setErr(e.message))
    return () => { on = false }
  }, [ready, name])
  const mine = now == null ? undefined : guestDay(now), pick = q?.pick ?? (user ? null : mine?.pick) ?? null, answer = q?.answer ?? (user ? null : mine?.answer) ?? null
  const guess = async (id: string) => {
    if (!q || answer || busy) return
    setBusy(id); setErr('')
    try {
      const r = (await post('/daily', { day: q.day, pick: id })) as unknown as { answer: string; streak: Streak | null }
      setQ({ ...q, pick: id, answer: r.answer }); answered({ day: q.day, pick: id, answer: r.answer, right: r.answer === id }, r.streak)
    } catch (e) { setErr((e as Error).message) }
    setBusy(null)
  }
  const right = q?.options.find((o) => o.id === answer), n = streak?.current ?? 0
  return (
    <section className={'daily' + (answer ? (answer === pick ? ' won' : ' lost') : '')} aria-labelledby="daily-title">
      <div className="dailymap">{q && <svg viewBox="-20 -20 540 540" aria-label="Outline of today's mystery track" role="img" key={q.path.length}><path d={q.path} /><path className="runner" d={q.path} pathLength={100} /></svg>}</div>
      <div className="dailyside">
        <header><h2 id="daily-title">Name today's track</h2><Link href="/streak" className="dailycount" aria-label={`Streak: ${n} ${n === 1 ? 'day' : 'days'}. See your calendar.`}><Flame lit={n > 0} /><b>{n}</b></Link></header>
        {now != null && <Week streak={streak} now={now} />}
        <div className="guesses">{(q?.options ?? [0, 1, 2, 3].map((i) => ({ id: String(i), name: '…' }))).map((o, i) => (
          <button key={o.id} disabled={!q || !!answer || !!busy} className={answer ? (o.id === answer ? 'yes' : o.id === pick ? 'no' : '') : busy === o.id ? 'try' : ''} onClick={() => guess(o.id)}><i aria-hidden>{'ABCD'[i]}</i><span>{o.name}</span>{answer && o.id === answer && <b>Correct</b>}{answer && o.id === pick && pick !== answer && <b>Your pick</b>}</button>))}</div>
        <p role={err ? 'alert' : 'status'} className="dailysay">{err || (right ? <>{pick === answer ? (n > 1 ? `${n} days in a row.` : 'Your streak has started.') : `It was ${right.name}, so your streak starts again.`} A new track arrives at midnight. <Link href={`/tracks/${right.id}`}>See {right.name} in 3D</Link></>
          : n > 0 ? 'Get it right to keep your streak alive.' : 'One guess a day. Get it right to start a streak.')}</p>
        {ready && !user && answer && <p className="dailysave"><Link className="mini" href="/login?new=1&next=/streak">Save your streak to an account</Link></p>}
      </div>
    </section>
  )
}
