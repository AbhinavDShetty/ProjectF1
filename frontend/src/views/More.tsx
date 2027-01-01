'use client'
import { useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Select from '../ui/Select'
import { Link } from '../ui/Link'
import { Article, Driver, Team, useApi, useLast } from '../api'
import { Bar, Flag, Img, Initials, PageHead, Status } from '../ui/bits'

// ------------------------------------------------------------ news
const ago = (t: number | null) => {
  if (!t) return ''
  const m = Math.max(1, Math.round((Date.now() / 1000 - t) / 60))
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}
export const Story = ({ a }: { a: Article }) => (
  <a className="story" href={a.link} target="_blank" rel="noreferrer">
    <Img src={a.image} alt="" fallback={null} />
    <h3>{a.title}</h3><p>{a.summary}</p><small>{a.source}, {ago(a.time)}</small>
  </a>
)

export function News() {
  const { data, error } = useApi<{ items: Article[]; failed: string[] }>('/news', 600000)
  const [src, setSrc] = useState('')
  const [n, setN] = useState(24)
  const items = data?.items.filter((a) => !src || a.source === src) ?? []
  return (
    <>
      <PageHead title="News">
        <div className="tabs" role="group" aria-label="Source">
          {['', ...new Set(data?.items.map((a) => a.source))].map((s) => <button key={s} aria-pressed={src === s} onClick={() => { setSrc(s); setN(24) }}>{s || 'All sources'}</button>)}
        </div>
      </PageHead>
      <div className="wrap">
        {!data ? <Status error={error} what="news" /> : <>
          {data.failed.length > 0 && <p className="note">Not responding right now: {data.failed.join(', ')}.</p>}
          <div className="stories">{items.slice(0, n).map((a) => <Story key={a.link} a={a} />)}</div>
          {items.length > n && <button className="slant wide-btn" onClick={() => setN(n + 24)}>Show more</button>}
        </>}
      </div>
    </>
  )
}

// ------------------------------------------------------------ standings
type St = {
  year: number; years: number[]
  drivers: { pos: string; id: string; name: string; points: number; wins: number; podiums: number; team: Team | null }[]
  constructors: { pos: string; id: string; name: string; color: string; points: number }[]
  progress: { id: string; name: string; color: string; points: [number, number][] }[]
}

function Progress({ s }: { s: St }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 900, H = 380, R = 150, L = 40, B = 28
  const rounds = Math.max(...s.progress.flatMap((d) => d.points.map((p) => p[0])))
  const top = Math.max(...s.progress.flatMap((d) => d.points.map((p) => p[1])))
  if (!(rounds > 1) || !(top > 0)) return null
  const x = (r: number) => L + ((r - 1) / (rounds - 1)) * (W - L - R)
  const y = (p: number) => 12 + (1 - p / top) * (H - B - 12)
  const step = [5, 10, 25, 50, 100, 200].find((k) => top / k <= 5) ?? 200
  // Push end labels apart so close finishes stay readable.
  const ends = s.progress.filter((d) => d.points.length).map((d) => ({ d, y: y(d.points.at(-1)![1]) })).sort((a, b) => a.y - b.y)
  ends.forEach((e, i) => { if (i && e.y < ends[i - 1].y + 17) e.y = ends[i - 1].y + 17 })
  const val = (d: St['progress'][0], r: number) => d.points.filter((p) => p[0] <= r).at(-1)?.[1] ?? 0
  const seen = new Set<string>()
  return (
    <figure className="chart">
      <h2>Title race</h2>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Points after each round for the top ${s.progress.length} drivers. Full totals are in the table below.`}
        onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); const px = ((e.clientX - b.left) / b.width) * W; setHover(Math.min(rounds, Math.max(1, Math.round(1 + ((px - L) / (W - L - R)) * (rounds - 1))))) }}
        onPointerLeave={() => setHover(null)}>
        {Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step).map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" /><text x={L - 8} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
        {Array.from({ length: rounds }, (_, i) => i + 1).filter((r) => r === 1 || r % 5 === 0).map((r) => <text key={r} x={x(r)} y={H - 6} textAnchor="middle">R{r}</text>)}
        {hover && <line x1={x(hover)} x2={x(hover)} y1={12} y2={H - B} className="cross" />}
        {s.progress.map((d) => {
          const mate = seen.has(d.color); seen.add(d.color) // team-mates share a colour, so dash the second
          return <path key={d.id} d={'M' + d.points.map((p) => `${x(p[0])} ${y(p[1])}`).join('L')} stroke={d.color} strokeDasharray={mate ? '6 4' : undefined} className="line" />
        })}
        {hover && s.progress.map((d) => <circle key={d.id} cx={x(hover)} cy={y(val(d, hover))} r={5} fill={d.color} className="ring" />)}
        {ends.map((e) => <text key={e.d.id} x={W - R + 10} y={e.y + 4} className="end">{e.d.name.split(' ').at(-1) === 'Jr.' ? e.d.name.split(' ').at(-2) : e.d.name.split(' ').at(-1)}</text>)}
      </svg>
      <figcaption className="note">{hover ? `After round ${hover}: ` + [...s.progress].sort((a, b) => val(b, hover) - val(a, hover)).map((d) => `${d.name} ${val(d, hover)}`).join(', ') : 'Championship points after each round. Point at the chart for exact totals.'}</figcaption>
    </figure>
  )
}

export function Standings() {
  const [year, setYear] = useState(new Date().getFullYear())
  const first = useApi<St>(`/standings/${year}`)
  // In January the new season has no standings yet, so show the last one.
  const back = useApi<St>(first.error && year === new Date().getFullYear() ? `/standings/${year - 1}` : null)
  const data = useLast(first.data ?? back.data)
  return (
    <>
      <PageHead title={`${data?.year ?? year} standings`}>
        {data && <div className="controls"><Select label="Season" value={data.year} onChange={setYear} options={[...data.years].sort((a, b) => b - a).map((y) => ({ value: y, label: String(y) }))} /></div>}
      </PageHead>
      <div className="wrap">
        {!data ? <Status error={back.error} what="standings" /> : <>
          <Progress s={data} />
          <div className="split band">
            <div><h2>Drivers</h2><div className="scroll"><table className="ptable"><thead><tr><th>Pos</th><th>Driver</th><th>Wins</th><th>Podiums</th><th>Points</th></tr></thead>
              <tbody>{data.drivers.map((d) => <tr key={d.id}><td>{d.pos}</td><th scope="row"><i className="chip" style={{ background: d.team?.color }} /><Link href={`/drivers/${d.id}`}>{d.name}</Link></th><td>{d.wins}</td><td>{d.podiums}</td><td>{d.points}</td></tr>)}</tbody></table></div></div>
            {data.constructors.length > 0 && <div><h2>Teams</h2><ol className="odds dark">{data.constructors.map((c) => <li key={c.id + c.pos}><span>{c.name}</span><Bar v={c.points} max={data.constructors[0].points || 1} color={c.color} /><b>{c.points}</b></li>)}</ol></div>}
          </div>
        </>}
      </div>
    </>
  )
}

// ------------------------------------------------------------ compare
type Duel = { a: number; b: number }
type Cmp = { a: Driver; b: Driver; together: number; race: Duel; quali: Duel; mates: { races: number; race: Duel; quali: Duel } }

export function Compare() {
  const sp = useSearchParams(), router = useRouter()
  const all = useApi<Driver[]>('/drivers')
  const a = sp.get('a') ?? 'max-verstappen'
  const b = sp.get('b') ?? (a === 'lewis-hamilton' ? 'max-verstappen' : 'lewis-hamilton')
  const { data: c, error } = useApi<Cmp>(a !== b ? `/compare?a=${a}&b=${b}` : null)
  const choose = (k: 'a' | 'b', v: string) => router.replace('/compare?' + new URLSearchParams({ a, b, [k]: v }), { scroll: false })
  const names = [...(all.data ?? [])].sort((x, y) => x.last.localeCompare(y.last))
  const rate = (n: number, s: number) => (s ? ((n / s) * 100).toFixed(1) : '0') + '%'
  const lines: [string, string | number, string | number, number, number][] = c ? [
    ['Titles', c.a.titles, c.b.titles, c.a.titles, c.b.titles], ['Wins', c.a.wins, c.b.wins, c.a.wins, c.b.wins],
    ['Win rate', rate(c.a.wins, c.a.starts), rate(c.b.wins, c.b.starts), c.a.wins / (c.a.starts || 1), c.b.wins / (c.b.starts || 1)],
    ['Podium rate', rate(c.a.podiums, c.a.starts), rate(c.b.podiums, c.b.starts), c.a.podiums / (c.a.starts || 1), c.b.podiums / (c.b.starts || 1)],
    ['Poles', c.a.poles, c.b.poles, c.a.poles, c.b.poles], ['Starts', c.a.starts, c.b.starts, c.a.starts, c.b.starts],
    ...(c.together ? [['Finished ahead', c.race.a, c.race.b, c.race.a, c.race.b], ['Qualified ahead', c.quali.a, c.quali.b, c.quali.a, c.quali.b]] as [string, number, number, number, number][] : []),
    ...(c.mates.races ? [['Ahead as team-mates', c.mates.race.a, c.mates.race.b, c.mates.race.a, c.mates.race.b]] as [string, number, number, number, number][] : []),
  ] : []
  return (
    <>
      <PageHead title="Compare drivers">
        <div className="controls">{(['a', 'b'] as const).map((k) => <Select key={k} label={k === 'a' ? 'First driver' : 'Second driver'} value={k === 'a' ? a : b} onChange={(v) => choose(k, v)} options={names.map((d) => ({ value: d.id, label: d.name, hint: d.from === d.to ? String(d.from) : `${d.from}–${d.current ? 'now' : d.to}` }))} />)}</div>
      </PageHead>
      <div className="wrap">
        {a === b ? <p className="status">Pick two different drivers.</p> : !c ? <Status error={error} what="the comparison" /> : <>
          <div className="versus">{[c.a, c.b].map((d) => <Link key={d.id} href={`/drivers/${d.id}`} className={d.cutout ? 'cut' : ''} style={{ '--team': d.team?.color } as React.CSSProperties}><Img src={d.cutout ?? d.photo?.src} alt="" fallback={<Initials d={d} />} /><strong>{d.last}</strong><span><Flag cc={d.cc} name={d.country} /> {d.from}–{d.current ? 'now' : d.to}</span></Link>)}</div>
          <table className="duel"><thead className="sr"><tr><th>{c.a.name}</th><th>Stat</th><th>{c.b.name}</th></tr></thead><tbody>{lines.map(([l, x, y, m, n]) => <tr key={l}><td className={m > n ? 'hi' : ''}>{x}</td><th scope="row">{l}</th><td className={n > m ? 'hi' : ''}>{y}</td></tr>)}</tbody></table>
          <p className="note">{c.together ? `They have been in ${c.together} races together. Head-to-heads count only races where both finished.` : 'They never raced each other.'}</p>
        </>}
      </div>
    </>
  )
}

// ------------------------------------------------------------ credits
type Cr = { name: string; author: string; license: string; page: string }
export function Credits() {
  const { data, error } = useApi<{ drivers: Cr[]; circuits: Cr[] }>('/credits')
  return (
    <>
      <PageHead title="Photo credits"><p>Historic driver and circuit photos come from Wikimedia Commons, under the licences below. Pictures of current drivers and cars are from formula1.com and belong to Formula 1.</p></PageHead>
      <section className="wrap band"><h2>3D scenes</h2><ul className="credits">
        <li><a href="https://sketchfab.com/3d-models/ea3bde709b1e4dc9b0ec8557d106ed42" target="_blank" rel="noreferrer">F1 2026 concept car</a> Qvist_Designs, CC BY 4.0. Split into parts by BadCodesGG; painted, given a driver and moving wings here.</li>
        <li>Team colours on the cars seen from above and in the lap view are taken from the official car pictures of 2023 to 2026 on formula1.com and belong to the teams and Formula 1. Wing lettering and some race numbers are redrawn.</li>
        <li>Straight mode zones and overtake points come from the FIA circuit maps of 2026. DRS zones are read from <a href="https://openf1.org" target="_blank" rel="noreferrer">OpenF1</a> car data of 2025 and 2024 qualifying, and corner numbers from <a href="https://multiviewer.app" target="_blank" rel="noreferrer">MultiViewer</a>. Where a straight mode zone ends is mostly read from the braking point of a measured lap.</li>
        <li><a href="https://polyhaven.com" target="_blank" rel="noreferrer">Sky, asphalt, grass, gravel, concrete and trees</a> Poly Haven, CC0</li>
        <li><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">Roads, buildings, woods and water</a> OpenStreetMap contributors, ODbL</li>
        <li><a href="https://s2maps.eu" target="_blank" rel="noreferrer">Ground colours on the aerial maps</a> Sentinel-2 cloudless by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016 and 2017), CC BY 4.0. Colours adjusted here.</li>
      </ul></section>
      <div className="wrap">{!data ? <Status error={error} what="credits" /> : (['circuits', 'drivers'] as const).map((k) => <section key={k} className="band"><h2>{k === 'circuits' ? 'Tracks' : 'Drivers'}</h2><ul className="credits">{data[k].map((c) => <li key={c.page + c.name}><a href={c.page} target="_blank" rel="noreferrer">{c.name}</a> {c.author}, {c.license || 'see source'}</li>)}</ul></section>)}</div>
    </>
  )
}
