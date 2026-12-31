'use client'
import { useEffect, useMemo, useState } from 'react'
import { Circuit, lapTime, useApi } from '../api'
import { Car, CAR, LapFile, makePath, Path, simulate } from '../lib/lap'
import { read } from '../lib/tel'
import Plot, { Key, Series } from '../ui/Plot'
import Select from '../ui/Select'
import { PageHead, Status } from '../ui/bits'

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
  const [car, setCar] = useState<Car>(CAR), [cur, setCur] = useState<number | null>(null), [more, setMore] = useState<Extra | null>(null), [wcur, setW] = useState<number | null>(null)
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
  const real = file.lap, changed = KNOBS.some(([k]) => car[k] !== CAR[k])
  // Runs begin at different points of the lap, so shift everything to the scene's own zero.
  const line = (r: { s: number[]; v: number[]; start: number }): [number, number][] => { const L = file.length; return r.s.map((s, i) => [(s + r.start) % L, r.v[i]] as [number, number]).sort((a, b) => a[0] - b[0]) }
  const lines: Series[] = [...(real ? [{ id: real.code, color: real.color, pts: line(real) }] : []), ...(changed ? [{ id: 'Before', color: '#8d8d86', dash: true, pts: line(base) }] : []), { id: 'Yours', color: '#ff3120', pts: line(run) }]
  const d = run.time - base.time, peak = more ? Math.max(.05, ...more.tries.map((t) => Math.abs(t.dt))) : 1, low = more?.sweep.reduce((a, b) => (b[1] < a[1] ? b : a))
  return (
    <div className="bench">
      <div className="knobs">
        {KNOBS.map(([k, n, u, a, b, st, h]) => <label key={k} className="slide"><span>{n}<b>{car[k].toFixed(st < .1 ? 2 : st < 1 ? 1 : 0)} {u}</b></span><input type="range" min={a} max={b} step={st} value={car[k]} onChange={(e) => setCar({ ...car, [k]: +e.target.value })} /><small>{h}</small></label>)}
        <div className="controls"><button className="mini" onClick={() => setCar(CAR)} disabled={!changed}>Back to 2026</button><button className="mini" onClick={() => setCar({ ...CAR, mass: 805, ice: 630, ers: 120, energy: 4, cla: 6, cda: 1.35, cdaStraight: 1.2 })}>Try a 2025-style car</button></div>
      </div>
      <div>
        <dl className="stats three">
          <div><dt>Simulated lap</dt><dd aria-live="polite">{lapTime(run.time)}</dd><p>{changed ? `${d < 0 ? '−' : '+'}${Math.abs(d).toFixed(3)} s against the 2026 car` : `2026 car at ${name}`}</p></div>
          {real && <div><dt>Real lap</dt><dd>{lapTime(real.time)}</dd><p>{real.name}, {real.year} {real.session.toLowerCase()}</p></div>}
          <div><dt>Top speed</dt><dd>{Math.round(Math.max(...run.v))}</dd><p>km/h, using {run.used.toFixed(1)} MJ of electric energy</p></div>
        </dl>
        <Plot title="Speed, km/h" series={lines} x={[0, file.length]} y={[40, 380]} height={300} cursor={cur} onCursor={setCur} fmtX={(v) => v + ' m'} tip={(x) => lines.map((l) => { const s = l.pts; return <span key={l.id}><i className="chip" style={{ background: l.color }} />{l.id} {read(s.map((p) => p[0]), s.map((p) => p[1]!), x).toFixed(0)}</span> })} />
        <p className="keys">{lines.map((l) => <Key key={l.id} color={l.color} dash={l.dash}>{l.id === 'Yours' ? 'Your car' : l.id === 'Before' ? '2026 car' : real!.name}</Key>)}</p>
        <div className="split band">
          <div><h2>What is worth the most?</h2>{more ? <ul className="factors">{more.tries.map((t) => <li key={t.name}><span>{t.name}</span><span className="axis"><i className={t.dt > 0 ? 'down' : 'up'} style={{ width: `${(Math.abs(t.dt) / peak) * 50}%` }} /></span><b>{t.dt < 0 ? '−' : '+'}{Math.abs(t.dt).toFixed(3)}</b></li>)}</ul> : <p className="note" role="status">Running laps…</p>}<p className="note">Seconds per lap, starting from your car. Minus is faster.</p></div>
          <div><h2>Best wing level</h2>{more ? <Plot title="Lap time by wing level" series={[{ id: 'Lap', color: '#ff3120', dots: true, pts: more.sweep }]} x={[-6, 6]} y={[Math.min(...more.sweep.map((p) => p[1])) - .1, Math.max(...more.sweep.map((p) => p[1])) + .1]} height={220} cursor={wcur} onCursor={setW} fmtY={(v) => v.toFixed(1)} fmtX={(v) => (v > 0 ? '+' : '') + v} tip={(x) => { const p = more.sweep[Math.round(x) + 6]; return `Level ${p[0]}: ${lapTime(p[1])}` }} note={`${Math.abs(low![0]) === 6 ? `Still getting faster at level ${low![0]}, the end of our range.` : `Quickest at level ${low![0]}.`} Each level adds 5% downforce and 4% drag, a rate we chose for illustration.`} /> : <p className="note">Running laps…</p>}</div>
        </div>
        <p className="note">This is a simple point-mass model: grip, power, drag and an energy budget. It ignores tyre temperature, weight transfer, bumps and banking. On average it lands within about 4% of real 2026 qualifying laps, so trust the differences more than the lap time itself.</p>
      </div>
    </div>
  )
}

export default function CarLab() {
  const tracks = useApi<Circuit[]>('/circuits').data
  const [ids, setIds] = useState<string[]>([]), [id, setId] = useState('spa-francorchamps')
  const [data, setData] = useState<{ id: string; track: number[][]; file: LapFile } | null>(null), [err, setErr] = useState('')
  useEffect(() => { fetch('/scenes/index.json').then((r) => r.json()).then(setIds, () => {}) }, [])
  useEffect(() => {
    let on = true; setErr('')
    Promise.all([fetch(`/scenes/${id}.json`), fetch(`/laps/${id}.json`)]).then(async ([a, b]) => { const s = await a.json(), file = await b.json(); if (on) setData({ id, track: s.track, file }) }).catch(() => on && setErr('This track could not be loaded. Try another one.'))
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
