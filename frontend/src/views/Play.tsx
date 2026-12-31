'use client'
import { useCallback, useEffect, useState } from 'react'
import { day, Driver, get, Race } from '../api'
import { Countdown, Img, Initials, Letters, PageHead, Status } from '../ui/bits'
import Select from '../ui/Select'

type Side = { picks: { id: string; name: string }[]; points: number } | null
type Game = {
  race: Race; locked: boolean; me: { id: string; name: string } | null; pick: string[] | null; model: { id: string; name: string }[] | null
  drivers: Driver[]; board: { id: string; name: string; points: number; races: number; last: number | null }[]
  last: { race: string; podium: { id: string; name: string }[]; me: Side; model: Side } | null
  rules: { exact: number; podium: number; perfect: number }
}
const KEY = 'apex-player'
const PLACES = ['Winner', 'Second', 'Third']

export function Play() {
  const [g, setG] = useState<Game | null>(null)
  const [err, setErr] = useState(''), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [pick, setPick] = useState<(string | null)[]>([null, null, null])
  const auth = () => ({ 'X-Player': localStorage.getItem(KEY) ?? '' })
  const load = useCallback(() => get<Game>('/game', { headers: auth() }).then((x) => { setG(x); if (x.pick) setPick(x.pick); setErr('') }, (e: Error) => setErr(e.message)), [])
  useEffect(() => { load() }, [load])

  const send = async (path: string, body: object) => get<{ token?: string }>(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth() }, body: JSON.stringify(body) })
  const save = async () => {
    setBusy(true); setErr(''); setMsg('')
    try {
      if (!g?.me) localStorage.setItem(KEY, (await send('/game/join', { name })).token!)
      await send('/game/picks', { picks: pick })
      await load()
      setMsg('Your podium is saved. You can change it until the race starts.')
    } catch (e) {
      const m = (e as Error).message
      await load() // a name may have been created even if the pick was not
      setErr(m)
    }
    setBusy(false)
  }
  if (!g) return <><PageHead title="Beat the model" /><div className="wrap"><Status error={err} what="the game" /></div></>
  const put = (i: number, id: string) => { setMsg(''); setPick((p) => p.map((x, j) => (j === i ? id : x === id ? p[i] : x))) }
  const by = new Map(g.drivers.map((d) => [d.id, d]))
  const opts = [...g.drivers].sort((a, b) => a.last.localeCompare(b.last)).map((d) => ({ value: d.id, label: d.name, hint: d.team?.name, mark: <i className="chip" style={{ background: d.team?.color }} /> }))
  const full = pick.every(Boolean)
  return (
    <>
      <PageHead title="Beat the model">
        <p>Pick the podium for the {g.race.name}. A driver in the right place scores {g.rules.exact}, a podium in the wrong place {g.rules.podium}, and all three in order adds {g.rules.perfect} more. The model plays by the same rules and deadline.</p>
      </PageHead>
      <div className="wrap">
        <section className="pickbox" aria-label="Your podium">
          {g.locked ? <p className="lede">Picks are closed: the race has started.</p> : (
            <form className="pickform" onSubmit={(e) => { e.preventDefault(); if (full && !busy) save() }}>
              {PLACES.map((l, i) => <Select key={l} label={l} value={pick[i]} options={opts} onChange={(v) => put(i, v)} placeholder="Pick a driver" />)}
              {!g.me && <label className="field">Your player name<input type="text" required minLength={2} maxLength={20} value={name} onChange={(e) => setName(e.target.value)} placeholder="Shown on the table" autoComplete="nickname" /></label>}
              <button className="slant" disabled={!full || busy}>{busy ? 'Saving…' : g.pick ? 'Save changes' : 'Lock in my podium'}</button>
            </form>
          )}
          <p className={err ? 'formmsg bad' : 'formmsg'} role={err ? 'alert' : 'status'}>{err || msg}</p>
          <div className="podium">
            {[1, 0, 2].map((i) => {
              const d = pick[i] ? by.get(pick[i]!) : undefined
              return (
                <div key={i} className={'step s' + (i + 1)} style={{ '--team': d?.team?.color ?? '#3a3c3c' } as React.CSSProperties}>
                  {d && <Img key={d.id} src={d.cutout ?? d.photo?.src} alt="" fallback={<Initials d={d} />} eager />}
                  <div><b>{i + 1}</b><span>{d?.name ?? 'Empty'}</span></div>
                </div>
              )
            })}
          </div>
          {!g.locked && <div className="closes"><p>Picks close {day(g.race.start, { weekday: 'long', day: 'numeric', month: 'long' })}</p><Countdown to={g.race.start} /></div>}
          {g.model && g.model.length > 0 && <p className="lede">The model picked {g.model.map((d) => d.name).join(', ')}.</p>}
          {!g.model && !g.locked && <p className="note">You will see the model's podium once yours is saved. Your name and picks are kept on this browser, with no account or email.</p>}
        </section>

        <div className="split band">
          <section>
            <h2>{g.race.year} table</h2>
            {g.board.length ? <div className="scroll"><table className="ptable board"><thead><tr><th>Pos</th><th>Player</th><th>Races</th><th>Last race</th><th>Points</th></tr></thead>
              <tbody>{g.board.map((r, i) => <tr key={r.id} className={r.id === g.me?.id ? 'you' : r.id === 'model' ? 'bot' : ''}><td>{i + 1}</td><th scope="row">{r.name}{r.id === g.me?.id && <small>You</small>}</th><td>{r.races}</td><td>{r.last ?? '–'}</td><td>{r.points}</td></tr>)}</tbody></table></div>
              : <p>No picks yet this season. Make the first one.</p>}
          </section>
          <section>
            <h2>Last race</h2>
            {g.last && (g.last.me || g.last.model) ? <dl className="stats">
              <div><dt>{g.last.race} podium</dt><dd className="sm"><Letters text={g.last.podium.map((d) => d.name).join(' ')} /></dd></div>
              {g.last.me && <div><dt>You picked {g.last.me.picks.map((d) => d.name).join(', ')}</dt><dd>{g.last.me.points}</dd></div>}
              {g.last.model && <div><dt>The model picked {g.last.model.picks.map((d) => d.name).join(', ')}</dt><dd>{g.last.model.points}</dd></div>}
            </dl> : <p>Scores appear here after the first race you pick.</p>}
          </section>
        </div>
      </div>
    </>
  )
}
