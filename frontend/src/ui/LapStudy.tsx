'use client'
import { MutableRefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { lapTime, pct } from '../api'
import type { LapWorld } from '../lib/lapWorld'
import { Study, study } from '../lib/study'
import { read } from '../lib/tel'
import { Tick, Ticks, useWide } from './LapHud'
import Plot, { Key, Series } from './Plot'
import { Layers, SECTOR, spans, timeAt, Zones, ZONE } from '../lib/zones'
import type { LapLink } from './Scene3D'

type Feed = { world: LapWorld; st: Study; ticks: MutableRefObject<Ticks> }
// Layout effects end before the page parts they draw on are gone, so no late frame meets a missing canvas.
const useTicks = (ticks: Feed['ticks'], f: Tick, deps: unknown[]) => useLayoutEffect(() => { const all = ticks.current; all.add(f); return () => { all.delete(f) } }, deps) // eslint-disable-line react-hooks/exhaustive-deps

const LANES: [string, string, number, number, string][] = [['Speed', '#f1efe9', 40, 350, 'km/h'], ['Throttle', '#4cc38a', 0, 100, '%'], ['Brake', '#ff3120', 0, 1, ''], ['Gear', '#ffd012', 1, 8, ''], ['Revs', '#c792ff', 5000, 13000, 'rpm'], ['Cornering', '#3f94ff', -6, 6, 'g'], ['Braking and drive', '#ff9a5c', -6, 6, 'g']]

/** Numbers and moving traces for this instant of the lap. */
export function LiveData({ world: { run, real }, st, ticks }: Feed) {
  const cv = useRef<HTMLCanvasElement>(null), box = useRef<HTMLDivElement>(null)
  const cols = useMemo(() => [run.v, run.thr, run.brk, run.gear, run.rpm, st.lat, st.long], [run, st])
  const cells: [string, (i: number) => string, boolean?][] = useMemo(() => {
    const next = (i: number) => st.turns.find((q) => q.i > i), last = (i: number) => st.turns.findLast((q) => q.i <= i), sec = (i: number) => st.sectors.find((s) => i < s.to) ?? st.sectors.at(-1)
    return [
      ['Distance', (i) => `${Math.round(run.s[i])} m`], ['Lap done', (i) => pct(run.s[i] / run.s[run.s.length - 1])],
      ['Sector', (i) => (sec(i) ? `S${sec(i)!.n}, ${((i - sec(i)!.from) / 10).toFixed(1)} s` : '–')], ['Next corner', (i) => { const q = next(i); return q ? `${q.n}, in ${Math.round(q.s - run.s[i])} m` : 'Finish' }],
      ['Last corner', (i) => { const q = last(i); return q ? `${Math.round(q.min)} km/h` : '–' }], ['Corner radius', (i) => { const g = Math.abs(st.lat[i]) * 9.81, r = (run.v[i] / 3.6) ** 2 / Math.max(0.01, g); return r > 900 ? 'Straight' : `${Math.round(r)} m` }],
      ['Total force', (i) => st.sum[i].toFixed(1) + ' g'], ['Height', (i) => `${st.alt[i].toFixed(0)} m, ${st.grade[i] >= 0 ? '+' : '−'}${Math.abs(st.grade[i]).toFixed(1)}%`],
      ['Downforce', (i) => `${Math.round(st.down[i]).toLocaleString('en-GB')} kg`, true], ['Air drag', (i) => `${Math.round(st.drag[i])} kW`, true],
      ['Power at wheels', (i) => `${Math.round(st.power[i])} kW`, true], ['Harvestable', (i) => `${st.caught[i].toFixed(1)} MJ`, true],
    ]
  }, [run, st])
  useEffect(() => { // match the canvas to its size on screen
    const c = cv.current!, o = new ResizeObserver(() => { const d = Math.min(2, devicePixelRatio); c.width = c.clientWidth * d; c.height = c.clientHeight * d }); o.observe(c)
    return () => o.disconnect()
  }, [])
  const k = useRef(0)
  useTicks(ticks, (t) => {
    if (k.current++ % 2) return
    const i = Math.min(run.v.length - 1, Math.round(t * 10)), c = cv.current!, g = c.getContext('2d')!, d = Math.min(2, devicePixelRatio), w = c.width, h = c.height / LANES.length
    if (k.current % 6 === 1) box.current!.querySelectorAll('dd').forEach((e, n) => { const s = cells[n][1](i); if (e.textContent !== s) e.textContent = s })
    // Six seconds behind the car and three ahead, dimmed.
    const X = (q: number) => ((q - t + 6) / 9) * w, mid = X(t)
    g.clearRect(0, 0, w, c.height); g.lineJoin = 'round'
    LANES.forEach(([name, color, a, b, unit], n) => {
      const y0 = n * h, Y = (v: number) => y0 + h - 4 * d - ((v - a) / (b - a)) * (h - 20 * d), col = cols[n], from = Math.max(0, Math.floor((t - 6) * 10)), to = Math.min(col.length - 1, Math.ceil((t + 3) * 10)), hold = name === 'Gear' || name === 'Brake'
      g.fillStyle = '#ffffff0a'; g.fillRect(0, y0 + h - d, w, d)
      const trace = (p: number, q: number, dim: number) => { g.globalAlpha = dim; g.beginPath(); for (let j = p; j <= q; j++) { if (hold && j > p) g.lineTo(X(j / 10), Y(col[j - 1])); g.lineTo(X(j / 10), Y(col[j])) } g.stroke(); g.globalAlpha = 1 }
      g.strokeStyle = color; g.lineWidth = 1.6 * d; trace(from, i, 1); trace(i, to, 0.28)
      g.font = `600 ${10.5 * d}px "Archivo Variable", sans-serif`; g.fillStyle = '#a5a59d'; g.fillText(name, 0, y0 + 10 * d)
      g.fillStyle = '#f1efe9'; g.textAlign = 'right'; g.fillText(name === 'Brake' ? (col[i] ? 'On' : 'Off') : unit === 'g' ? `${col[i] >= 0 ? '+' : '−'}${Math.abs(col[i]).toFixed(1)} g` : `${Math.round(col[i]).toLocaleString('en-GB')} ${unit}`, w, y0 + 10 * d); g.textAlign = 'left'
    })
    g.fillStyle = '#ff3120'; g.fillRect(mid - d / 2, 0, d, c.height)
  }, [run, st, cells, cols])
  return (
    <div className="livebox" ref={box}>
      <canvas ref={cv} role="img" aria-label="Moving traces of speed, pedals, gear, revs and forces" />
      <dl>{cells.map(([n, , guess]) => <div key={n} className={guess ? 'guess' : ''}><dt>{n}</dt><dd>–</dd></div>)}</dl>
      <p>Dimmed names are estimates from our car model.{!real && ' The whole lap is simulated.'}</p>
    </div>
  )
}

/** The circuit seen from above, coloured by speed, with the car on it. */
function SpeedMap({ world: { run, path: p }, st, ticks, go, zones, layers }: Feed & { go: (i: number) => void; zones: Zones | null; layers: Layers }) {
  const dot = useRef<SVGCircleElement>(null)
  const m = useMemo(() => {
    const at = (i: number) => { const u = ((run.start + run.s[i]) / p.step) % p.n, k = Math.floor((u + p.n) % p.n), f = u - Math.floor(u), q = (k + 1) % p.n; return [p.x[k] + (p.x[q] - p.x[k]) * f, p.z[k] + (p.z[q] - p.z[k]) * f] }
    const pts = run.v.map((_, i) => at(i)), xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0, k = 560 / Math.max(w, h)
    const XY = pts.map(([x, y]) => [20 + (x - x0) * k, 20 + (y - y0) * k]), lo = st.low.v, hi = st.top.v
    const parts: { d: string; c: string }[] = []
    for (let i = 0; i < XY.length - 1; i += 4) { const f = (run.v[i] - lo) / (hi - lo); parts.push({ d: 'M' + XY.slice(i, i + 5).map((q) => q.map((x) => x.toFixed(1)).join(' ')).join('L'), c: `hsl(${Math.round(4 + f * 196)} 88% ${Math.round(56 - f * 6)}%)` }) }
    // Zones as a green line beside the track, sectors as a bar across it where each begins.
    const scale = zones ? run.s[run.s.length - 1] / zones.length : 1, idx = (m: number) => Math.max(0, Math.min(XY.length - 1, Math.round(timeAt(run, m * scale) * 10)))
    const nor = (i: number) => { const a = XY[Math.max(0, i - 2)], b = XY[Math.min(XY.length - 1, i + 2)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [-dy / l, dx / l] }
    const side = (a: number, b: number) => 'M' + XY.slice(a, b + 1).map((q, j) => { const e = nor(a + j); return `${(q[0] + e[0] * 11).toFixed(1)} ${(q[1] + e[1] * 11).toFixed(1)}` }).join('L')
    const bar = (m: number, r: number) => { const i = idx(m), q = XY[i], e = nor(i); return `M${q[0] - e[0] * r} ${q[1] - e[1] * r}L${q[0] + e[0] * r} ${q[1] + e[1] * r}` }
    const zone = zones ? spans(zones, layers.zone).flatMap(([a, b]) => (a <= b ? [side(idx(a), idx(b))] : [side(idx(a), XY.length - 1), side(0, idx(b))])) : []
    return { XY, parts, zone, secs: zones && layers.sectors ? [0, ...zones.sectors].map((x) => bar(x, 17)) : [], over: zones && layers.zone === 'sm' ? zones.marks.map(([t, x]) => ({ t, d: bar(x, 13) })) : [], w: w * k + 40, h: h * k + 40 }
  }, [run, p, st, zones, layers.zone, layers.sectors])
  useTicks(ticks, (t) => { const a = t * 10, i = Math.min(m.XY.length - 2, Math.floor(a)), f = Math.min(1, a - i); dot.current?.setAttribute('transform', `translate(${m.XY[i][0] + (m.XY[i + 1][0] - m.XY[i][0]) * f} ${m.XY[i][1] + (m.XY[i + 1][1] - m.XY[i][1]) * f})`) }, [m])
  return (
    <figure className="dmap speedmap"><figcaption><b>Speed around the lap</b></figcaption>
      <svg viewBox={`0 0 ${m.w} ${m.h}`} role="img" aria-label="Track map coloured by speed">{m.zone.map((d, i) => <path key={'z' + i} d={d} className="zone" />)}{m.over.map((q) => <path key={q.t} d={q.d} className={'over ' + q.t.toLowerCase()}><title>Overtake mode {q.t.toLowerCase()}</title></path>)}{m.parts.map((q, i) => <path key={i} d={q.d} stroke={q.c} strokeLinecap="round" />)}
        {st.turns.map((q) => <g key={q.n} className="turn" onClick={() => go(q.a)}><circle cx={m.XY[q.i][0]} cy={m.XY[q.i][1]} r={11} /><text x={m.XY[q.i][0]} y={m.XY[q.i][1] + 4}>{q.n}</text></g>)}{m.secs.map((d, i) => <path key={'s' + i} d={d} className="cut" style={{ stroke: SECTOR[i] }} />)}<circle ref={dot} r={8} className="here" /></svg>
      {(m.zone.length > 0 || m.secs.length > 0) && <p className="keys">{m.secs.map((_, i) => <span className="key" key={i}><i className="chip" style={{ background: SECTOR[i] }} />S{i + 1} starts</span>)}{m.zone.length > 0 && <span className="key"><i className="chip" style={{ background: ZONE }} />{layers.zone === 'sm' ? 'Straight mode' : 'DRS'}</span>}{m.over.length > 0 && <><span className="key"><i className="chip" style={{ background: '#fff' }} />Overtake detection</span><span className="key"><i className="chip" style={{ background: '#c792ff' }} />Overtake activation</span></>}</p>}
      <p className="ramp"><span>{Math.round(st.low.v)}</span><i /><span>{Math.round(st.top.v)} km/h</span></p></figure>
  )
}

/** Everything about the lap being shown, under the picture and moving with it. */
export default function LapStudy({ link: { world, ticks, set, zones, layers } }: { link: LapLink }) {
  const { run, real, rivals } = world, wide = useWide()
  const st = useMemo(() => study(run, world.path, real), [run, world, real])
  const box = useRef<HTMLElement>(null), [cur, setCur] = useState<number | null>(null), n = useRef(0)
  const L = run.s[run.s.length - 1]
  useTicks(ticks, (t) => {
    if (!box.current || n.current++ % 2) return
    const a = Math.min(run.s.length - 1.01, t * 10), i = Math.floor(a); box.current.style.setProperty('--at', String((run.s[i] + (run.s[i + 1] - run.s[i]) * (a - i)) / L))
    const on = st.turns.findLast((q) => i >= q.a)?.n
    box.current.querySelectorAll<HTMLElement>('[data-turn]').forEach((e) => e.toggleAttribute('data-on', +e.dataset.turn! === on))
  }, [run, st])
  // Time lost or won against the solid car, metre by metre.
  const duel = useMemo(() => {
    const others = (rivals ?? []).filter((r) => !r.solid)
    if (!others.length) return null
    const secs = (a: number[]) => a.map((_, i) => i / 10), mine = secs(run.s), at = Array.from({ length: 401 }, (_, i) => (i / 400) * L)
    const cars = others.map(({ lap, color }) => { const t = secs(lap.s); return { code: lap.code, color, pts: at.map((d): [number, number] => [d, read(lap.s, t, d) - read(run.s, mine, d)]), speed: lap.s.map((s, i): [number, number] => [s, lap.v[i]]), lap } })
    const big = Math.max(0.1, ...cars.flatMap((c) => c.pts.map((p) => Math.abs(p[1])))) * 1.08
    return { cars, big }
  }, [rivals, run, L])
  const line = useMemo(() => { const one = (id: string, color: string, col: ArrayLike<number>): Series => ({ id, color, pts: run.s.map((s, i) => [s, col[i]] as [number, number]) }); return {
    v: [one('Speed', real?.color ?? '#ff3120', run.v)], g: [one('Cornering', '#3f94ff', st.lat), one('Braking and drive', '#ff9a5c', st.long)], thr: [one('Throttle', '#4cc38a', run.thr)], brk: [one('Brake', '#ff3120', run.brk)],
    gear: [one('Gear', '#ffd012', run.gear)], rpm: [one('Revs', '#c792ff', run.rpm)], alt: [one('Height', '#f1efe9', st.alt)], pw: [one('Power', '#ff3120', st.power), one('Drag', '#8d8d86', st.drag)], mj: [one('Energy', '#00d7b6', st.caught)],
  } }, [run, st, real])
  const seek = (s: number) => { let i = run.s.findIndex((x) => x >= s); if (i < 0) i = run.s.length - 1; set({ clock: i / 10 }) }
  const p = { x: [0, L] as [number, number], cursor: cur, onCursor: setCur, onPick: seek }, tip = (col: number[], f: (v: number) => string, hold = false) => (d: number) => `${Math.round(d)} m: ${f(read(run.s, col, d, hold))}`
  const g = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} g`
  const facts: [string, string, string][] = [
    ['Average', st.avg.toFixed(1), 'km/h'], ['Top speed', st.top.v.toFixed(0), `km/h at ${Math.round(st.top.s)} m`], ['Slowest', st.low.v.toFixed(0), `km/h at ${Math.round(st.low.s)} m`], ['Hardest stop', st.maxStop.toFixed(1), 'g'],
    ['Most cornering', st.maxLat.toFixed(1), 'g'], ['Best drive', st.maxGo.toFixed(1), 'g'], ['Gear changes', String(st.shifts), 'in the lap'], ['Brake uses', String(st.brakes), 'in the lap'],
    ['Longest flat out', st.longest.toFixed(1), 'seconds'], ['Highest revs', Math.round(st.rpm).toLocaleString('en-GB'), 'rpm'], ['Climbing', st.climb.toFixed(0), 'm in total'], ['Work done', st.work.toFixed(1), 'MJ at the wheels, estimated'],
  ]
  return (
    <section className="study" ref={box} aria-label="Lap telemetry">
      <div className="bandhead"><h2>Lap telemetry</h2><p>{real ? `${real.name}, ${lapTime(real.time)}, ${real.year} ${real.session.toLowerCase()}` : `Simulated 2026 car, ${lapTime(run.time)}`}</p></div>
      {!wide && <LiveData world={world} st={st} ticks={ticks} />}
      <dl className="tiles">{facts.map(([k, v, u]) => <div key={k}><dt>{k}</dt><dd>{v}</dd><p>{u}</p></div>)}</dl>
      <div className="studygrid">
        <div className="synced">
          {duel && real && <>
            <p className="keys"><Key color={rivals!.find((r) => r.solid)!.color}>{real.name}, {lapTime(real.time)}</Key>{duel.cars.map((c, i) => <Key key={i} color={c.color}>{c.lap.name}, {lapTime(c.lap.time)}</Key>)}</p>
            <Plot {...p} title={`Gap to ${real.code}, seconds. Below the line is ahead of ${real.code}`} series={duel.cars.map((c, i) => ({ id: `${c.code}${i}`, color: c.color, pts: c.pts }))} y={[-duel.big, duel.big]} height={190} zero tip={(d) => `${Math.round(d)} m: ${duel.cars.map((c) => { const g = c.pts[Math.round((d / L) * 400)][1]; return `${c.code} ${g < 0 ? '−' : '+'}${Math.abs(g).toFixed(3)}` }).join(', ')}`} />
          </>}
          <Plot {...p} title="Speed, km/h" series={duel ? [...duel.cars.map((c, i) => ({ id: `${c.code}${i}`, color: c.color, pts: c.speed })), { ...line.v[0], color: rivals!.find((r) => r.solid)!.color }] : line.v} y={[40, 360]} height={220} tip={(d) => `${Math.round(d)} m: ${duel ? [`${real!.code} ${read(run.s, run.v, d).toFixed(0)}`, ...duel.cars.map((c) => `${c.code} ${read(c.lap.s, c.lap.v, d).toFixed(0)}`)].join(', ') : read(run.s, run.v, d).toFixed(0)} km/h`} />
          <Plot {...p} title="Throttle, %" series={line.thr} y={[0, 100]} height={90} yTicks={2} tip={tip(run.thr, (v) => `${v.toFixed(0)}%`)} />
          <Plot {...p} title="Brake" series={line.brk} y={[0, 1]} height={56} yTicks={1} step fmtY={(v) => (v ? 'On' : 'Off')} tip={tip(run.brk, (v) => (v ? 'on' : 'off'), true)} />
          <Plot {...p} title="Forces, g: cornering in blue, braking and drive in orange" series={line.g} y={[-6, 6]} height={150} zero tip={(d) => `${Math.round(d)} m: ${g(read(run.s, st.lat, d))} across, ${g(read(run.s, st.long, d))} along`} />
          <Plot {...p} title="Gear" series={line.gear} y={[1, 8]} height={100} yTicks={7} step tip={tip(run.gear, String, true)} />
          <Plot {...p} title="Engine speed, rpm" series={line.rpm} y={[5000, 13000]} height={100} yTicks={3} fmtY={(v) => v / 1000 + 'k'} tip={tip(run.rpm, (v) => Math.round(v).toLocaleString('en-GB'))} />
          <Plot {...p} title="Power at the wheels and air drag, kW, estimated" series={line.pw} y={[-2500, 1000]} height={130} yTicks={4} zero tip={(d) => `${Math.round(d)} m: ${Math.round(read(run.s, st.power, d))} kW, drag ${Math.round(read(run.s, st.drag, d))} kW`} />
          <Plot {...p} title="Energy a 350 kW motor could recover, MJ, estimated" series={line.mj} y={[0, Math.max(1, st.caught.at(-1)!)]} height={90} yTicks={2} tip={tip(st.caught, (v) => v.toFixed(2) + ' MJ')} />
          <Plot {...p} title="Height above the lowest point, m" series={line.alt} y={[0, Math.max(5, ...st.alt)]} height={90} yTicks={2} fmtX={(v) => v + ' m'} tip={tip(st.alt, (v) => v.toFixed(1) + ' m')} />
        </div>
        <aside>
          <SpeedMap zones={zones} layers={layers} world={world} st={st} ticks={ticks} go={(i) => set({ clock: Math.max(0, i / 10 - 0.5) })} />
          <div><h3>What the feet are doing</h3><div className="split-bar" role="img" aria-label={`Full throttle ${pct(st.full)}, part throttle ${pct(st.part)}, coasting ${pct(st.coast)}, braking ${pct(st.brake)}`}>{([['Full throttle', st.full, '#4cc38a'], ['Part throttle', st.part, '#ffad1a'], ['Coasting', st.coast, '#77776f'], ['Braking', st.brake, '#ff3120']] as const).map(([k, v, c]) => <span key={k} style={{ flexGrow: v, background: c }} />)}</div>
            <p className="keys">{([['Full throttle', st.full, '#4cc38a'], ['Part throttle', st.part, '#ffad1a'], ['Coasting', st.coast, '#77776f'], ['Braking', st.brake, '#ff3120']] as const).map(([k, v, c]) => <span className="key" key={k}><i className="chip" style={{ background: c }} />{k} {pct(v)}</span>)}</p></div>
          <div><h3>Time in each gear</h3><ol className="gearbars">{st.gears.map((v, i) => <li key={i}><span><i style={{ transform: `scaleY(${v / Math.max(...st.gears)})` }} /></span><b>{i + 1}</b><small>{pct(v)}</small></li>)}</ol></div>
          {st.sectors.length > 0 && <div><h3>Sectors</h3><table className="ptable figs"><thead><tr><th></th><th>Time</th><th>Average</th><th>Top</th></tr></thead><tbody>{st.sectors.map((s) => <tr key={s.n}><th scope="row">S{s.n}</th><td>{s.time.toFixed(3)}</td><td>{s.avg.toFixed(0)}</td><td>{s.top.toFixed(0)}</td></tr>)}</tbody></table></div>}
        </aside>
      </div>
      <h3>Corner by corner</h3>
      <div className="scroll"><table className="ptable figs turns"><thead><tr><th>Corner</th><th>At</th><th>Turns</th><th>In</th><th>Slowest</th><th>Out</th><th>Gear</th><th>Radius</th><th>Braking for</th><th>Peak braking</th><th>Peak cornering</th><th>Time</th></tr></thead>
        <tbody>{st.turns.map((q) => <tr key={q.n} data-turn={q.n}><th scope="row"><button className="mini" aria-label={`Watch corner ${q.n}`} onClick={() => set({ clock: Math.max(0, q.a / 10 - 0.5) })}>{q.n}</button></th><td>{Math.round(q.s)} m</td><td>{q.right ? 'Right' : 'Left'}</td><td>{q.entry.toFixed(0)}</td><td className="peak">{q.min.toFixed(0)}</td><td>{q.exit.toFixed(0)}</td><td>{q.gear}</td><td>{q.radius > 500 ? '500+ m' : Math.round(q.radius) + ' m'}</td><td>{q.brakeFor ? Math.round(q.brakeFor) + ' m' : 'Lift only'}</td><td>{q.stop.toFixed(1)} g</td><td>{q.grip.toFixed(1)} g</td><td>{q.secs.toFixed(1)} s</td></tr>)}</tbody></table></div>
      <p className="note">Speeds in km/h. Click a chart, a number on the map or a corner to go there. Corners are found from speed dips, so the numbers are not the official turn numbers. {real ? 'Speed, pedals, gears and revs are measured about four times a second, which softens short peaks. Forces come from speed and the shape of the racing line.' : 'No car data exists for this track, so every number here comes from our lap simulator.'} Power, drag, downforce and energy use our own fitted car model, not team data.</p>
    </section>
  )
}
