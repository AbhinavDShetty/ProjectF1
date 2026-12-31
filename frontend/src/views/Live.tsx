'use client'
import { useEffect, useRef, useState } from 'react'
import { day, get, lapTime, pct, Row, Snap, useApi } from '../api'
import Select from '../ui/Select'
import { Bar, PageHead, Status } from '../ui/bits'
import TrackMap from '../ui/TrackMap'
import { Link } from '../ui/Link'
import { usePro } from '../ui/pro'

type Trail = { code: string; points: [number, number][] }[]
type LiveInfo = { trail?: Trail; active: boolean; source: string | null; richFeed: boolean; data: Snap | null; next: { name: string; circuit: string; start: string } | null }
type Meta = { start: number; end: number; trace: [number, number, number][]; totalLaps: number; laps: [number, number][] }
const STATE: Record<string, string> = { GREEN: 'Green flag', YELLOW: 'Yellow flag', SC: 'Safety car', VSC: 'Virtual safety car', RED: 'Red flag', CHEQUERED: 'Finished' }

const gapText = (r: Row, first: boolean) =>
  r.out ? 'Out' : first ? 'Leader' : r.gap == null ? '–' : typeof r.gap === 'number' ? '+' + r.gap.toFixed(3) : r.gap.toLowerCase()

/** Win chance by lap for the main contenders, up to the lap being shown. */
function Chances({ trail, s }: { trail: Trail; s: Snap }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 900, H = 300, L = 44, R = 70, B = 26
  const end = Math.max(s.totalLaps ?? 0, ...trail.flatMap((t) => t.points.map((p) => p[0])))
  const lap = s.official ? end : s.lap
  const lines = trail.map((t) => ({ ...t, points: t.points.filter((p) => p[0] <= lap), color: s.rows.find((r) => r.code === t.code)?.color ?? '#888' })).filter((t) => t.points.length)
  if (!lines.length || lines[0].points.length < 2) return null
  const x = (n: number) => L + ((n - 1) / (end - 1)) * (W - L - R), y = (v: number) => 10 + (1 - v) * (H - B - 10)
  const ends = lines.map((t) => ({ code: t.code, x: x(t.points.at(-1)![0]), y: y(t.points.at(-1)![1]) })).sort((a, b) => a.y - b.y)
  ends.forEach((e, i) => { if (i && e.y < ends[i - 1].y + 16) e.y = ends[i - 1].y + 16 })
  for (let i = ends.length - 1, max = H - B; i >= 0; i--, max -= 16) ends[i].y = Math.min(ends[i].y, max)
  const at = (t: Trail[0], n: number) => t.points.filter((p) => p[0] <= n).at(-1)?.[1] ?? 0
  const seen = new Set<string>()
  const n = Math.min(hover ?? lap, lap)
  return (
    <figure className="chart odds-chart">
      <h2>Win chance by lap</h2>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Win chance after each lap for the main contenders. Current values are in the timing table."
        onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); setHover(Math.max(2, Math.round(1 + (((e.clientX - b.left) / b.width) * W - L) / (W - L - R) * (end - 1)))) }} onPointerLeave={() => setHover(null)}>
        {[0, .25, .5, .75, 1].map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" /><text x={L - 8} y={y(v) + 4} textAnchor="end">{v * 100}%</text></g>)}
        {Array.from({ length: Math.floor(end / 10) }, (_, i) => (i + 1) * 10).map((v) => <text key={v} x={x(v)} y={H - 4} textAnchor="middle">Lap {v}</text>)}
        {hover && <line x1={x(n)} x2={x(n)} y1={10} y2={H - B} className="cross" />}
        {lines.map((t) => { const mate = seen.has(t.color); seen.add(t.color); return <path key={t.code} className="line" stroke={t.color} strokeDasharray={mate ? '6 4' : undefined} d={'M' + t.points.map((p) => `${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('L')} /> })}
        {hover && lines.map((t) => <circle key={t.code} cx={x(n)} cy={y(at(t, n))} r={5} fill={t.color} className="ring" />)}
        {ends.map((e) => <text key={e.code} x={e.x + 9} y={e.y + 4} className="end">{e.code}</text>)}
      </svg>
      <figcaption className="note">{hover ? `Lap ${n}: ` : 'Now: '}{[...lines].sort((a, b) => at(b, n) - at(a, n)).map((t) => `${t.code} ${pct(at(t, n))}`).join(', ')}</figcaption>
    </figure>
  )
}

function Board({ s, trace, speed, trail }: { s: Snap; trace?: [number, number, number][]; speed: number; trail?: Trail }) {
  const odds = s.rows.some((r) => r.win != null)
  const rich = s.rows.some((r) => r.gap != null || r.tyre)
  return (
    <div className="live">
      <div className={'flagbar f-' + s.state}>
        <strong>{STATE[s.state] ?? s.state}</strong>
        {s.lap > 0 && <span>Lap {s.lap}{s.totalLaps ? ` of ${s.totalLaps}` : ''}</span>}
        {s.official && <span>Official result, including penalties</span>}
        {s.fastest && <span>Fastest lap {s.fastest.code} {lapTime(s.fastest.time)}</span>}
        {s.weather && <span>Air {s.weather.air.toFixed(0)}°, track {s.weather.track.toFixed(0)}°{s.weather.rain ? ', rain' : ', dry'}</span>}
      </div>
      <div className="scroll tower">
        <table>
          <thead><tr><th>Pos</th><th>Driver</th>{odds && <th>Win chance</th>}{rich && <><th>Gap</th><th>Ahead</th><th>Last lap</th><th>Best</th><th>Tyre</th><th>Stops</th></>}</tr></thead>
          <tbody>
            {s.rows.map((r, i) => (
              <tr key={r.code + r.name} className={r.out ? 'out' : ''}>
                <td>{r.out ? '' : r.pos ?? i + 1}</td>
                <th scope="row"><i className="chip" style={{ background: r.color }} /><abbr title={r.name}>{rich ? r.code : r.name}</abbr>{r.inPit && <em>Pit</em>}</th>
                {odds && <td className="wc">{r.win != null && <><Bar v={r.win} max={1} color={r.color} />{pct(r.win)}</>}</td>}
                {rich && <>
                  <td>{gapText(r, i === 0)}</td>
                  <td>{r.out || i === 0 || typeof r.interval !== 'number' ? '' : '+' + r.interval.toFixed(3)}</td>
                  <td>{lapTime(r.last)}</td>
                  <td className={s.fastest?.code === r.code ? 'purple' : ''}>{lapTime(r.best)}</td>
                  <td>{r.tyre ? <span className={'tyre t-' + r.tyre} title={`${r.tyre.toLowerCase()}, ${r.tyreAge} laps old`}><b>{r.tyre[0]}</b> {r.tyreAge}</span> : '–'}</td>
                  <td>{r.pits}</td>
                </>}
              </tr>
            ))}
          </tbody>
        </table>
        {odds && <p className="note">{rich ? 'Win chance comes from gaps, laps left, stops made and form before the race, fitted on races since 2023. It drops when a driver pits and recovers as others stop.' : 'Rough win chance: this feed has no gaps, so they are assumed from running order.'}</p>}
      </div>
      <aside>
        {trace && trace.length > 20 && <figure><TrackMap trace={trace} rows={s.rows} speed={speed} /><figcaption className="note">Car positions are estimated from lap times. The top three are named.</figcaption></figure>}
        {s.messages.length > 0 && <>
          <h2>Race control</h2>
          <ol className="rc" data-lenis-prevent tabIndex={0} aria-label="Race control messages">{s.messages.map((m, i) => <li key={m.t + '-' + i}>{m.lap && <b>Lap {m.lap}</b>}{m.text}</li>)}</ol>
        </>}
      </aside>
      {trail && <Chances trail={trail} s={s} />}
    </div>
  )
}

function Replay() {
  const list = useApi<{ key: number; name: string; country: string; date: string }[]>('/replays')
  const [key, setKey] = useState<number | null>(null)
  const id = key ?? list.data?.[0]?.key ?? null
  const { pro } = usePro(), picked = list.data?.find((r) => r.key === id)
  const race = useRef(id)
  race.current = id
  const meta = useApi<Meta>(id ? `/replays/${id}` : null)
  const trail = useApi<Trail>(id && meta.data ? `/replays/${id}/chances` : null)
  const [t, setT] = useState<number | null>(null)
  const [speed, setSpeed] = useState(10)
  const [play, setPlay] = useState(true)
  const [snap, setSnap] = useState<Snap | null>(null)
  const [err, setErr] = useState('')
  const m = meta.data
  const now = m ? Math.min(m.end, t ?? m.start) : 0

  useEffect(() => { setT(null); setSnap(null); setPlay(true) }, [id])
  useEffect(() => {
    if (!m || !play) return
    const h = setInterval(() => setT((v) => Math.min(m.end, (v ?? m.start) + speed)), 1000)
    return () => clearInterval(h)
  }, [m, play, speed])
  useEffect(() => { if (m && now >= m.end) setPlay(false) }, [m, now])

  // One request at a time: on a slow server the clock moves on before the answer arrives.
  const want = useRef<string | null>(null), busy = useRef(false)
  useEffect(() => {
    if (!m || !id) return
    want.current = `/replays/${id}/at?t=${now}`
    if (busy.current) return
    busy.current = true
    const next = async () => {
      while (want.current) {
        const path = want.current
        want.current = null
        try {
          const s = await get<Snap>(path)
          if (path.startsWith(`/replays/${race.current}/`)) setSnap(s)
          setErr('')
        } catch (e) { setErr((e as Error).message) }
      }
      busy.current = false
    }
    next()
  }, [m, id, now])

  if (!list.data) return <Status error={list.error} what="past races" />
  if (!list.data.length) return <p className="status">No finished races to replay yet.</p>
  return (
    <>
      <div className="controls">
        <Select label="Race" value={id} onChange={setKey} options={list.data.map((r) => ({ value: r.key, label: `${r.country}, ${r.name}`, hint: day(r.date) }))} />
        {m && <>
          <button className="slant" onClick={() => { if (now >= m.end) setT(m.start); setPlay(!play) }}>{play ? 'Pause' : now >= m.end ? 'Watch again' : 'Play'}</button>
          <Select label="Speed" value={speed} onChange={setSpeed} options={[1, 5, 10, 30].map((s) => ({ value: s, label: s + '×' }))} />
          <label className="scrub">Lap {snap?.lap ?? 0} of {m.totalLaps}
            <input type="range" min={m.start} max={m.end} step={1} value={now} onChange={(e) => setT(+e.target.value)} aria-valuetext={`Lap ${snap?.lap ?? 0}`} />
          </label>
        </>}
      </div>
      {pro && picked && <p className="golinks"><Link href={`/strategy?y=${picked.date.slice(0, 4)}&s=${id}`}>Race pace for this race</Link><Link href={`/telemetry?y=${picked.date.slice(0, 4)}&s=${id}`}>Telemetry for this race</Link></p>}
      {err && <p className="status" role="alert">{err}</p>}
      {m && snap ? <Board s={snap} trace={m.trace} speed={play ? speed : 0} trail={trail.data} />
        : <Status error={meta.error} what="the race. The first time takes about 20 seconds" />}
    </>
  )
}

export default function Live() {
  const { data, error } = useApi<LiveInfo>('/live', 5000)
  if (!data) return <><PageHead title="Live timing" /><div className="wrap"><Status error={error} what="live timing" /></div></>
  const on = data.active
  return (
    <>
      <PageHead title={on ? `${data.data?.session.circuit ?? ''} ${data.data?.session.name ?? 'Live'}` : 'Live timing'}>
        {on
          ? <p>{data.source === 'espn' ? 'Showing running order only. Add an OpenF1 login to the backend for gaps, tyres and race control.' : 'Updating every few seconds.'}</p>
          : <p>Nothing is on track right now. {data.next && <>Next up is {data.next.name.replace(/^Day (\d)/, 'pre-season testing, day $1,')} at {data.next.circuit}, {day(data.next.start, { weekday: 'long', day: 'numeric', month: 'long' })} at {new Date(data.next.start).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} your time.</>} Until then, watch a past race back.</p>}
      </PageHead>
      <section className="wrap">
        {on ? data.data ? <Board s={data.data} trace={data.data.trace} speed={1} trail={data.trail} /> : <Status what="the live feed" /> : <Replay />}
      </section>
    </>
  )
}
