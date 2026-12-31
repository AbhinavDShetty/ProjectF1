'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Circuit, lapTime, useApi } from '../api'
import { Car, CAR, LapFile, makePath, Path, simulate } from '../lib/lap'
import { read } from '../lib/tel'
import Plot, { Key, Series } from '../ui/Plot'
import Select from '../ui/Select'
import { PageHead, Status } from '../ui/bits'
import { Jump, signed, Tiles } from '../ui/Deep'
import { study } from '../lib/study'

/** Ready-made cars. The 2025 one uses rough published power figures; the others show one idea pushed hard. */
const SETUPS: [string, string, Partial<Car>][] = [
  ['2026 car', 'Our fitted starting point', {}], ['2025-style car', 'Heavier, more engine, small motor', { mass: 805, ice: 630, ers: 120, energy: 4, cla: 6, cda: 1.35, cdaStraight: 1.2 }],
  ['Monza special', 'Thin wings, high top speed', { cla: 4.3, cda: 0.98, cdaStraight: 0.74 }], ['Monaco special', 'All the wing it can carry', { cla: 7, cda: 1.55, cdaStraight: 1.15 }], ['Flat battery', 'Engine only, for the whole lap', { energy: 0 }],
]
const ELSEWHERE: [string, string][] = [['monza', 'Monza'], ['monaco', 'Monaco'], ['spa-francorchamps', 'Spa'], ['silverstone', 'Silverstone'], ['hungaroring', 'Hungaroring'], ['suzuka', 'Suzuka']]
const KEYS = ['mass', 'ice', 'ers', 'energy', 'cla', 'cda', 'cdaStraight', 'grip'] as const
const load = async (id: string) => { const [a, b] = await Promise.all([fetch(`/scenes/${id}.json`), fetch(`/laps/${id}.json`)]); return { track: (await a.json()).track as number[][], file: (await b.json()) as LapFile } }

/** The circuit coloured by where the changed car is quicker. */
function Where({ path, a, b, cur }: { path: Path; a: ArrayLike<number>; b: ArrayLike<number>; cur: number | null }) {
  const g = useMemo(() => {
    const X = Array.from(path.x), Z = Array.from(path.z), x0 = Math.min(...X), z0 = Math.min(...Z), k = 560 / Math.max(Math.max(...X) - x0, Math.max(...Z) - z0)
    return { p: X.map((x, i) => [20 + (x - x0) * k, 20 + (Z[i] - z0) * k]), w: (Math.max(...X) - x0) * k + 40, h: (Math.max(...Z) - z0) * k + 40 }
  }, [path])
  const dv = Array.from(a, (v, i) => (b[i] - v) * 3.6), max = Math.max(1, ...dv.map(Math.abs)), n = path.n, parts = 90
  const here = cur == null ? null : g.p[Math.round(cur / path.step) % n]
  return <figure className="dmap"><figcaption><b>Where your car is quicker</b></figcaption><svg viewBox={`0 0 ${g.w} ${g.h}`} role="img" aria-label="Track map coloured by the speed difference between your car and the 2026 car">
    {Array.from({ length: parts }, (_, i) => { const p = Math.floor((i / parts) * n), q = Math.floor(((i + 1) / parts) * n), v = dv.slice(p, q).reduce((x, y) => x + y, 0) / (q - p) / max, d = Array.from({ length: q - p + 1 }, (_, j) => g.p[(p + j) % n]).map(([x, y], j) => `${j ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(''); return <path key={i} d={d} style={{ stroke: `color-mix(in srgb, ${v > 0 ? '#3ecf6a' : '#ff3120'} ${Math.round(Math.min(1, Math.abs(v) * 1.4) * 100)}%, #55585a)` }} /> })}
    {here && <circle cx={here[0]} cy={here[1]} r={8} className="here" />}</svg><p className="note">Green is quicker than the 2026 car, red is slower. The biggest difference is {max.toFixed(0)} km/h.</p></figure>
}

/** The same changes tried on circuits of very different kinds. */
function Elsewhere({ car }: { car: Car }) {
  const [rows, set] = useState<{ id: string; name: string; base: number; mine: number }[] | null>(null), paths = useRef<Record<string, Path>>({})
  useEffect(() => {
    let on = true; set(null)
    const h = setTimeout(async () => {
      const out = []
      for (const [id, name] of ELSEWHERE) try {
        const p = (paths.current[id] ??= await load(id).then((d) => makePath(d.track, d.file)))
        await new Promise((r) => setTimeout(r, 0)); if (!on) return
        out.push({ id, name, base: simulate(p, CAR).time, mine: simulate(p, car).time })
      } catch { /* leave that track out */ }
      if (on) set(out)
    }, 900)
    return () => { on = false; clearTimeout(h) }
  }, [car])
  if (!rows) return <p className="note" role="status">Running the other tracks…</p>
  const max = Math.max(.05, ...rows.map((r) => Math.abs(r.mine - r.base)))
  return <ul className="factors">{rows.map((r) => { const d = r.mine - r.base; return <li key={r.id}><span>{r.name}</span><span className="axis"><i className={d > 0 ? 'down' : 'up'} style={{ width: `${(Math.abs(d) / max) * 50}%` }} /></span><b>{signed(d, 2)}</b></li> })}</ul>
}

const KNOBS: [keyof Car, string, string, number, number, number, string][] = [
  ['mass', 'Mass with driver and fuel', 'kg', 700, 900, 5, 'The 2026 minimum is 768 kg.'],
  ['ice', 'Engine power', 'kW', 300, 700, 10, 'About 400 kW in 2026, about 630 kW in 2025.'],
  ['ers', 'Electric power', 'kW', 0, 500, 10, '350 kW in 2026, 120 kW in 2025.'],
  ['energy', 'Electric energy per lap', 'MJ', 0, 12, 0.5, 'What the battery can spend over one lap.'],
  ['cla', 'Downforce (Cl × area)', 'm²', 2, 8, 0.1, 'Fitted to real laps.'],
  ['cda', 'Drag in corners (Cd × area)', 'm²', 0.6, 2, 0.02, 'Fitted to real laps.'],
  ['cdaStraight', 'Drag on straights (Cd × area)', 'm²', 0.5, 2, 0.02, 'Lower than in corners when the wings open.'],
  ['grip', 'Tyre grip', '', 1.1, 2.1, 0.02, 'Friction before downforce is added.'],
]
/** Changes a team might argue about, each tried on its own. */
const TRIES: [string, (c: Car) => Car][] = [
  ['10 kg lighter', (c) => ({ ...c, mass: c.mass - 10 })], ['10 kW more engine power', (c) => ({ ...c, ice: c.ice + 10 })], ['1 MJ more electric energy', (c) => ({ ...c, energy: c.energy + 1 })],
  ['5% more downforce', (c) => ({ ...c, cla: c.cla * 1.05 })], ['5% less drag', (c) => ({ ...c, cda: c.cda * .95, cdaStraight: c.cdaStraight * .95 })], ['2% more tyre grip', (c) => ({ ...c, grip: c.grip * 1.02 })],
  ['Wings fixed shut', (c) => ({ ...c, cdaStraight: c.cda })],
]
const WING = Array.from({ length: 13 }, (_, i) => i - 6)
const wing = (c: Car, n: number): Car => ({ ...c, cla: c.cla * (1 + n * .05), cda: c.cda * (1 + n * .04), cdaStraight: c.cdaStraight * (1 + n * .04) })

type Extra = { tries: { name: string; dt: number }[]; sweep: [number, number][] }

function Bench({ id, track, file, name }: { id: string; track: number[][]; file: LapFile; name: string }) {
  const path: Path = useMemo(() => makePath(track, file), [track, file])
  const [car, setCar] = useState<Car>(CAR), [said, setSaid] = useState(''), [cur, setCur] = useState<number | null>(null), [more, setMore] = useState<Extra | null>(null), [wcur, setW] = useState<number | null>(null)
  const base = useMemo(() => simulate(path, CAR), [path]), run = useMemo(() => simulate(path, car), [path, car])
  useEffect(() => {
    // Many laps to work out, so do them one at a time once the sliders rest.
    setMore(null)
    let on = true
    const wait = () => new Promise((r) => setTimeout(r))
    const h = setTimeout(async () => {
      const out: Extra = { tries: [], sweep: [] }
      for (const [n, f] of TRIES) { await wait(); if (!on) return; out.tries.push({ name: n, dt: simulate(path, f(car)).time - run.time }) }
      for (const n of WING) { await wait(); if (!on) return; out.sweep.push([n, simulate(path, wing(car, n)).time]) }
      setMore(out)
    }, 350)
    return () => { on = false; clearTimeout(h) }
  }, [path, car, run])
  // The address holds the setup, so a car can be bookmarked or sent to someone.
  useEffect(() => { const v = new URLSearchParams(location.search).get('car')?.split('_').map(Number); if (v?.length === KEYS.length && v.every(isFinite)) setCar(Object.fromEntries(KEYS.map((k, i) => { const [, , , a, b] = KNOBS.find((q) => q[0] === k)!; return [k, Math.max(a, Math.min(b, v[i]))] })) as Car) }, [])
  const link = () => `/car-lab?track=${id}&car=${KEYS.map((k) => +car[k].toFixed(3)).join('_')}`
  const share = () => { history.replaceState(history.state, '', link()); navigator.clipboard?.writeText(location.origin + link()).then(() => setSaid('Link copied'), () => setSaid('Copy the address from your browser')) }
  const A = useMemo(() => study(base, path, null), [base, path]), B = useMemo(() => study(run, path, null), [run, path])
  const real = file.lap, changed = KNOBS.some(([k]) => car[k] !== CAR[k])
  // Runs begin at different points of the lap, so shift everything to the scene's own zero.
  const line = (r: { s: number[]; v: number[]; start: number }): [number, number][] => { const L = file.length; return r.s.map((s, i) => [(s + r.start) % L, r.v[i]] as [number, number]).sort((a, b) => a[0] - b[0]) }
  const lines: Series[] = [...(real ? [{ id: real.code, color: real.color, pts: line(real) }] : []), ...(changed ? [{ id: 'Before', color: '#8d8d86', dash: true, pts: line(base) }] : []), { id: 'Yours', color: '#ff3120', pts: line(run) }]
  const speeds = useMemo(() => { const same = (vs: ArrayLike<number>) => { const t = [0]; for (let i = 0; i < path.n; i++) t.push(t[i] + path.step / Math.max(1, (vs[i] + vs[(i + 1) % path.n]) / 2)); return t }; const x = same(base.vs), y = same(run.vs); return x.map((t, i) => [i * path.step, y[i] - t] as [number, number]) }, [base, run, path])
  const swing = Math.max(.05, ...speeds.map((p) => Math.abs(p[1])))
  const d = run.time - base.time, peak = more ? Math.max(.05, ...more.tries.map((t) => Math.abs(t.dt))) : 1, low = more?.sweep.reduce((a, b) => (b[1] < a[1] ? b : a))
  return (<>
    <div className="setups" role="group" aria-label="Ready-made cars">{SETUPS.map(([n, w, c]) => { const v = { ...CAR, ...c }; return <button key={n} aria-pressed={KEYS.every((k) => v[k] === car[k])} onClick={() => setCar(v)}><b>{n}</b><span>{w}</span></button> })}</div>
    <div className="bench">
      <div className="knobs">
        {KNOBS.map(([k, n, u, a, b, st, h]) => <label key={k} className="slide"><span>{n}<b>{car[k].toFixed(st < .1 ? 2 : st < 1 ? 1 : 0)} {u}</b></span><input type="range" min={a} max={b} step={st} value={car[k]} onChange={(e) => setCar({ ...car, [k]: +e.target.value })} /><small>{h}</small></label>)}
        <div className="controls"><button className="mini" onClick={() => setCar(CAR)} disabled={!changed}>Start again</button><button className="mini" onClick={share}>Copy link to this car</button></div><p className="note" role="status">{said}</p>
      </div>
      <div>
        <Tiles of={[['Simulated lap', <span key="t" aria-live="polite">{lapTime(run.time)}</span>, changed ? `${signed(d)} s against the 2026 car` : `2026 car at ${name}`], ...(real ? [['Real lap', lapTime(real.time), `${real.name}, ${real.year} ${real.session.toLowerCase()}`, real.color] as [string, string, string, string]] : []),
          ['Top speed', Math.round(B.top.v), `km/h${changed ? `, ${signed(B.top.v - A.top.v, 0)}` : ''}`], ['Average', Math.round(B.avg), `km/h${changed ? `, ${signed(B.avg - A.avg, 1)}` : ''}`], ['Slowest corner', Math.round(B.low.v), `km/h${changed ? `, ${signed(B.low.v - A.low.v, 1)}` : ''}`],
          ['Flat out', Math.round(B.full * 100) + '%', 'of the lap'], ['Hardest cornering', B.maxLat.toFixed(1), 'g'], ['Electric energy', run.used.toFixed(1), `MJ used of ${car.energy}`]]} />
        <Jump to={[['speed', 'Speed'], ['worth', 'What helps most'], ['wing', 'Wing level'], ['corner', 'Corner by corner'], ['others', 'Other tracks']]} />
        <div id="speed" className="lab"><div>
        <Plot title="Speed, km/h" series={lines} x={[0, file.length]} y={[40, 380]} height={300} cursor={cur} onCursor={setCur} fmtX={(v) => v + ' m'} tip={(x) => lines.map((l) => { const s = l.pts; return <span key={l.id}><i className="chip" style={{ background: l.color }} />{l.id} {read(s.map((p) => p[0]), s.map((p) => p[1]!), x).toFixed(0)}</span> })} />
        {changed && <Plot title="Time against the 2026 car, seconds" series={[{ id: 'Yours', color: '#ff3120', pts: speeds }]} x={[0, file.length]} y={[-swing, swing]} height={150} zero cursor={cur} onCursor={setCur} fmtY={(v) => (v > 0 ? '+' : '') + v} fmtX={(v) => v + ' m'} tip={(x) => signed(read(speeds.map((p) => p[0]), speeds.map((p) => p[1]), x)) + ' s'} />}
        <p className="keys">{lines.map((l) => <Key key={l.id} color={l.color} dash={l.dash}>{l.id === 'Yours' ? 'Your car' : l.id === 'Before' ? '2026 car' : real!.name}</Key>)}</p>
        </div><aside><Where path={path} a={base.vs} b={run.vs} cur={cur} /></aside></div>
        <div className="split band">
          <div id="worth"><h2>What is worth the most?</h2>{more ? <ul className="factors">{more.tries.map((t) => <li key={t.name}><span>{t.name}</span><span className="axis"><i className={t.dt > 0 ? 'down' : 'up'} style={{ width: `${(Math.abs(t.dt) / peak) * 50}%` }} /></span><b>{t.dt < 0 ? '−' : '+'}{Math.abs(t.dt).toFixed(3)}</b></li>)}</ul> : <p className="note" role="status">Running laps…</p>}<p className="note">Seconds per lap, starting from your car. Minus is faster.</p></div>
          <div id="wing"><h2>Best wing level</h2>{more ? <Plot title="Lap time by wing level" series={[{ id: 'Lap', color: '#ff3120', dots: true, pts: more.sweep }]} x={[-6, 6]} y={[Math.min(...more.sweep.map((p) => p[1])) - .1, Math.max(...more.sweep.map((p) => p[1])) + .1]} height={220} cursor={wcur} onCursor={setW} fmtY={(v) => v.toFixed(1)} fmtX={(v) => (v > 0 ? '+' : '') + v} tip={(x) => { const p = more.sweep[Math.round(x) + 6]; return `Level ${p[0]}: ${lapTime(p[1])}` }} note={`${Math.abs(low![0]) === 6 ? `Still getting faster at level ${low![0]}, the end of our range.` : `Quickest at level ${low![0]}.`} Each level adds 5% downforce and 4% drag, a rate we chose for illustration.`} /> : <p className="note">Running laps…</p>}</div>
        </div>
        <div className="split band">
          <div id="corner"><h2>Corner by corner</h2><div className="scroll"><table className="ptable figs"><thead><tr><th>Corner</th><th>At</th><th>Slowest</th>{changed && <th>Change</th>}<th>Gear</th><th>Cornering</th></tr></thead><tbody>{B.turns.map((t) => { const u = A.turns.reduce((m, q) => (Math.abs(q.s + base.start - t.s - run.start) < Math.abs(m.s + base.start - t.s - run.start) ? q : m), A.turns[0]), dv = t.min - u.min; return <tr key={t.n}><th scope="row">{t.n}</th><td>{Math.round((t.s + run.start) % file.length)} m</td><td>{Math.round(t.min)} km/h</td>{changed && <td className={Math.abs(dv) < .5 ? '' : dv > 0 ? 'good' : 'bad'}>{signed(dv, 0)}</td>}<td>{t.gear}</td><td>{t.grip.toFixed(1)} g</td></tr> })}</tbody></table></div></div>
          <div id="others"><h2>Other tracks</h2>{changed ? <Elsewhere car={car} /> : <p>Change the car and it will also run at Monza, Monaco, Spa, Silverstone, the Hungaroring and Suzuka.</p>}<p className="note">Seconds per lap against the 2026 car. A change that helps in one place often costs time in another.</p></div>
        </div>
        <p className="note">This is a simple point-mass model: grip, power, drag and an energy budget. It ignores tyre temperature, weight transfer, bumps and banking. On average it lands within about 4% of real 2026 qualifying laps, so trust the differences more than the lap time itself.</p>
      </div>
    </div></>
  )
}

export default function CarLab() {
  const tracks = useApi<Circuit[]>('/circuits').data
  const [ids, setIds] = useState<string[]>([]), [id, setId] = useState('spa-francorchamps')
  const [data, setData] = useState<{ id: string; track: number[][]; file: LapFile } | null>(null), [err, setErr] = useState('')
  useEffect(() => { const t = new URLSearchParams(location.search).get('track'); if (t && /^[a-z-]+$/.test(t)) setId(t) }, [])
  useEffect(() => { fetch('/scenes/index.json').then((r) => r.json()).then(setIds, () => {}) }, [])
  useEffect(() => {
    let on = true; setErr('')
    load(id).then((d) => { if (on) setData({ id, ...d }) }).catch(() => on && setErr('This track could not be loaded. Try another one.'))
    return () => { on = false }
  }, [id])
  const opts = (tracks ?? []).filter((c) => ids.includes(c.id)).sort((a, b) => +b.current - +a.current || a.name.localeCompare(b.name)).map((c) => ({ value: c.id, label: c.name, hint: c.country }))
  return (
    <>
      <PageHead title="Car lab"><p>Change the car, see what it does to a lap.</p><div className="controls"><Select label="Track" value={id} onChange={setId} options={opts} /></div></PageHead>
      <section className="wrap">{data && !err ? <Bench key={data.id} {...data} name={opts.find((o) => o.value === data.id)?.label ?? data.id} /> : <Status error={err || undefined} what="the track" />}</section>
    </>
  )
}
