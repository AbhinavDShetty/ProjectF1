'use client'
import dynamic from 'next/dynamic'
import { ReactNode, useEffect, useMemo, useState } from 'react'
import { Circuit, lapTime, useApi } from '../api'
import { CAR, LapFile, taper } from '../lib/lap'
import Plot, { Series, useWidth } from '../ui/Plot'
import { Bar, PageHead, Status } from '../ui/bits'
import { Link } from '../ui/Link'
import { Jump, Tiles } from '../ui/Deep'
const CarView = dynamic(() => import('../ui/CarView'), { ssr: false, loading: () => <div className="carview"><div className="stagecar" /></div> })

export type Print = { id: string; year: number; code: string; time: number; length: number; avg: number; top: number; low: number; full: number; brake: number; shifts: number; stop: number; shed: number; caught: number }
export function usePrints() {
  const [d, set] = useState<Print[] | null>(null), [e, err] = useState('')
  useEffect(() => { fetch('/laps/index.json').then((r) => { if (!r.ok) throw 0; return r.json() }).then(set, () => err('The lap numbers could not be loaded. Reload the page.')) }, [])
  return { data: d, error: e || undefined }
}

/** Name, unit, 2025, 2026, and "about" when the source rounds. */
const SIZES: [string, string, number, number, boolean, string][] = [
  ['Engine power', 'kW', 630, 400, true, 'Less fuel flow, so the motor has to do more.'], ['Electric motor', 'kW', 120, 350, false, 'Almost three times the push.'],
  ['Minimum weight', 'kg', 798, 768, true, 'About 30 kg came off.'], ['Longest wheelbase', 'mm', 3600, 3400, false, 'Shorter cars turn in more easily.'], ['Width', 'mm', 2000, 1900, false, 'A little more room to pass.'], ['Compression ratio', 'to 1', 18, 16, false, 'Air and fuel are squeezed less.'],
]
const SWAPS: [string, string, string][] = [['Overtaking', 'DRS, within 1 s', '0.5 MJ of extra energy, within 1 s'], ['Wings', 'Fixed, apart from DRS', 'Front and rear move on straights'], ['Motor on the turbo', 'MGU-H, since 2014', 'Removed'], ['Engine to electric', 'About 80 to 20', 'About 50 to 50']]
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

/** Stopping distance from the same grip and air numbers the simulator uses. */
function Stop() {
  const [v, set] = useState(320), [to, setTo] = useState(80), end = Math.min(to, v - 10)
  const run = (g: (u: number) => number) => { let u = v / 3.6, x = 0, t = 0; const p: [number, number][] = [[0, v]]; while (u > end / 3.6 && t < 20) { u -= g(u) * 0.01; x += u * 0.01; t += 0.01; p.push([x, u * 3.6]) } return { x, t, p } }
  const f1 = run((u) => CAR.grip * (KG + (0.5 * RHO * CAR.cla * u * u) / CAR.mass) + (0.5 * RHO * CAR.cda * u * u) / CAR.mass), road = run(() => KG)
  const [cur, setCur] = useState<number | null>(null), first = CAR.grip * (1 + (0.5 * RHO * CAR.cla * (v / 3.6) ** 2) / CAR.mass / KG) + (0.5 * RHO * CAR.cda * (v / 3.6) ** 2) / CAR.mass / KG
  return <div className="split"><div><label className="slide"><span>Braking from<b>{v} km/h</b></span><input type="range" min={100} max={350} step={5} value={v} onChange={(e) => set(+e.target.value)} /></label><label className="slide"><span>Down to<b>{end} km/h</b></span><input type="range" min={0} max={250} step={5} value={to} onChange={(e) => setTo(+e.target.value)} /></label>
    <Tiles of={[['F1 car', Math.round(f1.x) + ' m', `${f1.t.toFixed(1)} s, first bite ${first.toFixed(1)} g`], ['Road car at 1 g', Math.round(road.x) + ' m', `${road.t.toFixed(1)} s`, '#8d8d86']]} /><p className="note">The F1 car uses our fitted grip, downforce and drag, with perfect braking at the limit. A good road tyre on dry tarmac manages about 1 g.</p></div>
    <Plot title="Speed over distance, km/h" series={[{ id: 'F1', color: '#ff3120', pts: f1.p }, { id: 'Road', color: '#8d8d86', pts: road.p }]} x={[0, Math.ceil(road.x / 50) * 50]} y={[0, 360]} height={300} labels cursor={cur} onCursor={setCur} fmtX={(x) => x + ' m'} tip={(x) => `After ${Math.round(x)} m`} /></div>
}

/** Spend a lap's battery by hand: seconds of push against seconds of harvest. */
function Battery() {
  const [push, setP] = useState(20), [brk, setB] = useState(12), [lift, setL] = useState(6), use = push * CAR.ers / 1000, back = Math.min(7, brk * 0.25 + lift * 0.25), left = 4 + back - use
  return <div className="split"><div>
    <label className="slide"><span>Full electric push<b>{push} s</b></span><input type="range" min={0} max={45} value={push} onChange={(e) => setP(+e.target.value)} /></label><label className="slide"><span>Harvesting under braking<b>{brk} s</b></span><input type="range" min={0} max={20} value={brk} onChange={(e) => setB(+e.target.value)} /></label><label className="slide"><span>Harvesting at full throttle or lifting<b>{lift} s</b></span><input type="range" min={0} max={20} value={lift} onChange={(e) => setL(+e.target.value)} /></label></div>
    <div><div className="cell" role="img" aria-label={`Battery at the end of the lap: ${Math.max(0, left).toFixed(1)} of 4 megajoules`}><i style={{ transform: `scaleX(${Math.max(0, Math.min(1, left / 4))})`, background: left < 0 ? 'var(--kerb)' : undefined }} /><b>{left < 0 ? 'Empty' : Math.min(4, left).toFixed(1) + ' MJ left'}</b></div>
      <p className="say">{left < 0 ? <>You ran out <b className="bad">{(-left / (CAR.ers / 1000)).toFixed(1)} s</b> of push too early. That car is a passenger on the last straight.</> : left > 4 ? 'The battery is full before the line. Energy you could not store is lap time thrown away.' : left < .5 ? <><b className="good">Nearly perfect.</b> Empty at the line is what a qualifying lap wants.</> : `You crossed the line with ${left.toFixed(1)} MJ unspent. Push for ${(left / (CAR.ers / 1000)).toFixed(0)} more seconds.`}</p>
      <p className="note">Starts with a full 4 MJ. Spending {use.toFixed(1)} MJ, getting back {back.toFixed(1)} MJ of the 7 MJ allowed. We assume an average harvest of 250 kW.</p></div></div>
}

/** Two numbers from every track's lap, one dot each. */
function Kinds() {
  const { data } = usePrints(), tracks = useApi<Circuit[]>('/circuits').data, [ref, w] = useWidth<HTMLDivElement>(), [hot, setHot] = useState<string | null>(null)
  const H = 400, d = data ?? [], lo = (k: 'full' | 'avg') => Math.min(...d.map((x) => x[k])), hi = (k: 'full' | 'avg') => Math.max(...d.map((x) => x[k]))
  const X = (v: number) => 46 + ((v - lo('full')) / (hi('full') - lo('full') || 1)) * (w - 90), Y = (v: number) => H - 40 - ((v - lo('avg')) / (hi('avg') - lo('avg') || 1)) * (H - 70), name = (id: string) => tracks?.find((t) => t.id === id)?.name ?? id
  const ends = new Set([...d].sort((a, b) => a.avg - b.avg).filter((_, i, a) => i < 2 || i > a.length - 3).map((x) => x.id)), h = d.find((x) => x.id === hot)
  return <div ref={ref}><p className="say">{h ? <><b>{name(h.id)}</b>: {h.avg} km/h average, {Math.round(h.full * 100)}% flat out, {h.shifts} gear changes</> : 'Point at or tap a dot to read the track. Top right is flat out, bottom left is all corners.'}</p>{w > 50 && d.length > 0 && <svg className="plain kinds" width={w} height={H} role="img" aria-label="Average speed against share of the lap at full throttle, one dot for each track">
    <text x={0} y={14}>Average km/h</text><text x={w - 8} y={H - 6} textAnchor="end">Share of the lap at full throttle</text><text x={8} y={Y(lo('avg')) + 4}>{lo('avg')}</text><text x={8} y={Y(hi('avg')) + 4}>{hi('avg')}</text><text x={X(lo('full'))} y={H - 22} textAnchor="middle">{Math.round(lo('full') * 100)}%</text><text x={X(hi('full'))} y={H - 22} textAnchor="middle">{Math.round(hi('full') * 100)}%</text><path d={`M46 20V${H - 38}H${w - 20}`} className="grid" fill="none" />
    {d.map((x) => <g key={x.id} onPointerEnter={() => setHot(x.id)} onPointerDown={() => setHot(x.id)}><circle cx={X(x.full)} cy={Y(x.avg)} r={18} fill="transparent" /><circle cx={X(x.full)} cy={Y(x.avg)} r={hot === x.id ? 9 : 6} fill={hot === x.id ? '#f1efe9' : '#ff3120'} />{(ends.has(x.id) || hot === x.id) && <text x={X(x.full) + (X(x.full) > w - 170 ? -12 : 12)} y={Y(x.avg) + 4} textAnchor={X(x.full) > w - 170 ? 'end' : 'start'} className="end">{name(x.id)}</text>}</g>)}</svg>}</div>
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
        <div style={{ height: 40 }} /><Jump to={[['rules', '2026 rules'], ['power', 'Power'], ['air', 'Air'], ['stop', 'Braking'], ['energy', 'Energy'], ['gears', 'Gears'], ['tracks', 'Tracks']]} />
        <section className="band" id="rules"><h2>What changed for 2026</h2>
          <ul className="rules">{SIZES.map(([n, u, a, b, about, why]) => <li key={n}><h3>{n}</h3><p><b>{b.toLocaleString('en-GB')}</b> {u}</p><div><span>2025</span><i style={{ width: `${(a / Math.max(a, b)) * 100}%` }} /><em>{about && 'about '}{a.toLocaleString('en-GB')}</em></div><div className="new"><span>2026</span><i style={{ width: `${(b / Math.max(a, b)) * 100}%` }} /><em>{b.toLocaleString('en-GB')}</em></div><small>{why}</small></li>)}</ul>
          <ul className="swaps">{SWAPS.map(([n, a, b]) => <li key={n}><h3>{n}</h3><s>{a}</s><b>{b}</b></li>)}</ul>
          <p className="note">Sources: {SRC.map(([n, h], i) => <span key={h}>{i > 0 && ', '}<a href={h} target="_blank" rel="noreferrer">{n}</a></span>)}.</p></section>
        <div className="split band"><section id="power"><h2>Power</h2><Power /></section><section id="air"><h2>Air</h2><Aero /></section></div>
        <section className="band" id="stop"><h2>Braking</h2><Stop /></section>
        <section className="band" id="energy"><h2>Energy</h2><div className="split"><p className="lede">The battery is empty long before the lap is over.</p><div><p>At full power the electric motor uses 1 MJ about every 3 seconds. A qualifying lap may recharge about 7 MJ, cut from 8 MJ during 2026, which is around 20 seconds of full electric push. The rest of the lap is about where to spend it.</p><p>Braking alone does not always refill it. So cars also harvest at full throttle near the end of a straight, called super clipping, and drivers lift early for corners.</p></div></div><h3 className="gapup">Run a lap on the battery</h3><Battery /></section>
        <section className="band" id="gears"><h2>Gears, read from the data</h2><Gears /></section>
        <section className="band" id="tracks"><h2>Every track by numbers</h2><Kinds /><Prints /></section>
      </div>
    </>
  )
}
