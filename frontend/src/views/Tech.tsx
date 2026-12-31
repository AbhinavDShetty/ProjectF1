'use client'
import dynamic from 'next/dynamic'
import { ReactNode, useEffect, useMemo, useState } from 'react'
import { Circuit, lapTime, useApi } from '../api'
import { CAR, LapFile, taper } from '../lib/lap'
import Plot, { Series, useWidth } from '../ui/Plot'
import { Bar, PageHead, Status } from '../ui/bits'
import { Link } from '../ui/Link'
const CarView = dynamic(() => import('../ui/CarView'), { ssr: false, loading: () => <div className="carview"><div className="stagecar" /></div> })

export type Print = { id: string; year: number; code: string; time: number; length: number; avg: number; top: number; low: number; full: number; brake: number; shifts: number; stop: number; shed: number; caught: number }
export function usePrints() {
  const [d, set] = useState<Print[] | null>(null), [e, err] = useState('')
  useEffect(() => { fetch('/laps/index.json').then((r) => { if (!r.ok) throw 0; return r.json() }).then(set, () => err('The lap numbers could not be loaded. Reload the page.')) }, [])
  return { data: d, error: e || undefined }
}

const RULES: [string, string, string][] = [
  ['Engine power', 'about 630 kW', 'about 400 kW'], ['Electric motor power', '120 kW', '350 kW'], ['Split, engine to electric', 'about 80 to 20', 'about 50 to 50'], ['Motor on the turbo (MGU-H)', 'Yes', 'Removed'],
  ['Compression ratio', '18 to 1', '16 to 1'], ['Minimum weight', 'about 30 kg more', '768 kg'], ['Longest wheelbase', '3,600 mm', '3,400 mm'], ['Width', '2,000 mm', '1,900 mm'],
  ['Overtaking aid', 'DRS, within 1 s', '0.5 MJ extra energy, within 1 s'], ['Wings', 'Fixed, apart from DRS', 'Front and rear move on straights'],
]
const RHO = 1.2, KG = 9.81

function Power() {
  const [cur, set] = useState<number | null>(null), v = Array.from({ length: 73 }, (_, i) => i * 5)
  const lines: Series[] = [{ id: 'Total', color: '#f1efe9', pts: v.map((x) => [x, CAR.ice + taper(x, 350)]) }, { id: 'Engine', color: '#ff3120', pts: v.map((x) => [x, CAR.ice]) }, { id: 'Electric', color: '#3f94ff', pts: v.map((x) => [x, taper(x, 350)]) }]
  return <><Plot title="Power available by speed, kW" series={lines} x={[0, 360]} y={[0, 800]} height={280} labels cursor={cur} onCursor={set} fmtX={(x) => x + ' km/h'} tip={(x) => `${Math.round(x)} km/h: engine ${CAR.ice}, electric ${Math.round(taper(x, 350))}`} />
    <p className="note">The 350 kW and 400 kW levels come from published figures. The shape of the fade above 290 km/h is the one our simulator assumes. Officials also change it from track to track.</p></>
}

function Aero() {
  const [v, set] = useState(250), q = 0.5 * RHO * (v / 3.6) ** 2, down = (q * CAR.cla) / KG, drag = (q * CAR.cda) / 1000, even = Math.sqrt((2 * CAR.mass * KG) / (RHO * CAR.cla)) * 3.6
  return <><label className="slide"><span>Speed<b>{v} km/h</b></span><input type="range" min={0} max={350} step={5} value={v} onChange={(e) => set(+e.target.value)} /></label>
    <dl className="stats three"><div><dt>Downforce</dt><dd>{Math.round(down).toLocaleString('en-GB')}</dd><p>kg pushing down</p></div><div><dt>Drag</dt><dd>{drag.toFixed(1)}</dd><p>kN, or {Math.round(drag * v / 3.6)} kW to push through</p></div><div><dt>Cornering limit</dt><dd>{((CAR.grip * (CAR.mass + down)) / CAR.mass).toFixed(1)}</dd><p>g</p></div></dl>
    <p className="note">From our fitted car model, not team data. In this model downforce equals the weight of the car at about {Math.round(even / 5) * 5} km/h. Forces grow with the square of speed.</p></>
}

/** Engine speed against road speed: every gear shows up as its own straight line. */
function Gears() {
  const [f, setF] = useState<LapFile['lap']>(null), [ref, w] = useWidth<HTMLDivElement>()
  useEffect(() => { fetch('/laps/baku.json').then((r) => r.json()).then((d: LapFile) => setF(d.lap), () => {}) }, [])
  const pts = useMemo(() => { if (!f) return []; const out: { g: number; v: number; r: number }[] = []; f.v.forEach((v, i) => { if (i > 1 && i < f.v.length - 3 && f.gear[i - 2] === f.gear[i + 2] && f.gear[i] === f.gear[i + 2] && v > 40) out.push({ g: f.gear[i], v, r: f.rpm[i] }) }); return out }, [f])
  const k = Array.from({ length: 8 }, (_, i) => { const q = pts.filter((p) => p.g === i + 1).map((p) => p.v / p.r).sort((a, b) => a - b); return q.length > 5 ? q[q.length >> 1] * 1000 : null })
  const H = 320, X = (v: number) => 44 + (v / 360) * (w - 64), Y = (r: number) => H - 24 - ((r - 5000) / 8000) * (H - 40)
  return <div className="split"><div ref={ref}>{w > 0 && f && <svg className="plain" width={w} height={H} role="img" aria-label="Engine speed against road speed, one line for each gear">
    {[6, 8, 10, 12].map((r) => <g key={r}><line x1={44} x2={w - 20} y1={Y(r * 1000)} y2={Y(r * 1000)} className="grid" /><text x={36} y={Y(r * 1000) + 4} textAnchor="end">{r}k</text></g>)}
    {[100, 200, 300].map((v) => <text key={v} x={X(v)} y={H - 4} textAnchor="middle">{v} km/h</text>)}
    {pts.map((p, i) => <circle key={i} cx={X(p.v)} cy={Y(p.r)} r={2.6} fill="#ff3120" opacity={.55} />)}
    {k.map((s, i) => { const q = pts.filter((p) => p.g === i + 1); if (!s || !q.length) return null; const m = Math.max(...q.map((p) => p.v)); return <text key={i} className="end" x={X(m) - 3} y={Math.max(14, Y((m / s) * 1000) - 9)}>{i + 1}</text> })}
  </svg>}</div>
    <div><p>{f && `Every dot is a moment from ${f.name}'s ${f.year} ${f.session.toLowerCase()} lap in Baku.`} The slope of each line gives away the gear ratio.</p>
      <table className="ptable figs"><thead><tr><th>Gear</th><th>km/h per 1,000 rpm</th><th>At 12,000 rpm</th></tr></thead><tbody>{k.map((s, i) => <tr key={i}><th scope="row">{i + 1}</th><td>{s?.toFixed(1) ?? 'Not used enough'}</td><td>{s ? Math.round(s * 12) + ' km/h' : ''}</td></tr>)}</tbody></table></div></div>
}

const COLS: [keyof Print, string, (v: never) => ReactNode][] = [['time', 'Lap', (v: number) => lapTime(v)], ['avg', 'Average km/h', String], ['top', 'Top', String], ['low', 'Slowest', String], ['full', 'Full throttle', (v: number) => Math.round(v * 100) + '%'], ['brake', 'Braking', (v: number) => Math.round(v * 100) + '%'], ['shifts', 'Gear changes', String], ['stop', 'Hardest stop', (v: number) => v.toFixed(1) + ' g'], ['caught', 'Energy to harvest', (v: number) => v.toFixed(1) + ' MJ']] as never

function Prints() {
  const { data, error } = usePrints(), tracks = useApi<Circuit[]>('/circuits').data, [by, setBy] = useState<keyof Print>('full'), [up, setUp] = useState(false)
  if (!data) return <Status error={error} what="the laps" />
  const name = (id: string) => tracks?.find((t) => t.id === id)?.name ?? id
  const list = [...data].sort((a, b) => ((a[by] as number) - (b[by] as number)) * (up ? 1 : -1)), max = Math.max(...data.map((d) => d[by] as number))
  return <><div className="scroll"><table className="ptable figs sortable"><thead><tr><th>Track</th>{COLS.map(([k, n]) => <th key={k} aria-sort={by === k ? (up ? 'ascending' : 'descending') : 'none'}><button onClick={() => { if (by === k) setUp(!up); else { setBy(k); setUp(false) } }}>{n}{by === k ? (up ? ' ▲' : ' ▼') : ''}</button></th>)}</tr></thead>
    <tbody>{list.map((d) => <tr key={d.id}><th scope="row"><Link href={`/tracks/${d.id}`}>{name(d.id)}</Link></th>{COLS.map(([k, , f]) => <td key={k} className={by === k ? 'sorted' : ''}>{by === k && <Bar v={d[k] as number} max={max} />}{f(d[k] as never)}</td>)}</tr>)}</tbody></table></div>
    <p className="note">From the fastest recorded lap at each track, 2026 where one exists{data.some((d) => d.year < 2026) && `, otherwise ${[...new Set(data.filter((d) => d.year < 2026).map((d) => d.year))].join(' or ')} (${data.filter((d) => d.year < 2026).map((d) => name(d.id)).join(', ')})`}. Energy to harvest is our estimate: the speed a {CAR.mass} kg car sheds, as fast as a 350 kW motor could take it back.</p></>
}

const SRC: [string, string][] = [['Motor Sport on the mid-season changes', 'https://www.motorsportmagazine.com/articles/single-seaters/f1/2026-f1-mid-season-rules-changes-whats-been-agreed-and-why/'], ['The Race on the engine rules', 'https://www.the-race.com/formula-1/f1-2026-new-power-unit-engine-rules-explained/'], ['Honda on the 2026 regulations', 'https://global.honda/en/F1/features/2026_Commentary/regulations/'], ['Wikipedia, 2026 season', 'https://en.wikipedia.org/wiki/2026_Formula_One_World_Championship']]

export default function Tech() {
  return (
    <>
      <PageHead title="Tech"><p>How the 2026 cars work, with numbers from real laps.</p></PageHead>
      <div className="wrap">
        <CarView />
        <section className="band"><h2>What changed for 2026</h2><div className="scroll"><table className="ptable"><thead><tr><th>Item</th><th>2025</th><th>2026</th></tr></thead><tbody>{RULES.map(([a, b, c]) => <tr key={a}><th scope="row">{a}</th><td>{b}</td><td>{c}</td></tr>)}</tbody></table></div>
          <p className="note">Sources: {SRC.map(([n, h], i) => <span key={h}>{i > 0 && ', '}<a href={h} target="_blank" rel="noreferrer">{n}</a></span>)}.</p></section>
        <div className="split band"><section><h2>Power</h2><Power /></section><section><h2>Air</h2><Aero /></section></div>
        <section className="band"><h2>Energy</h2><div className="split"><p className="lede">The battery is empty long before the lap is over.</p><div><p>At full power the electric motor uses 1 MJ about every 3 seconds. A qualifying lap may recharge about 7 MJ, cut from 8 MJ during 2026, which is around 20 seconds of full electric push. The rest of the lap is about where to spend it.</p><p>Braking alone does not always refill it. So cars also harvest at full throttle near the end of a straight, called super clipping, and drivers lift early for corners.</p></div></div></section>
        <section className="band"><h2>Gears, read from the data</h2><Gears /></section>
        <section className="band"><h2>Every track by numbers</h2><Prints /></section>
      </div>
    </>
  )
}
