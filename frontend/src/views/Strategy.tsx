'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { lapTime, useApi } from '../api'
import { Lap, median, Session, TelDriver, TYRE } from '../lib/tel'
import Plot, { Series, useWidth } from '../ui/Plot'
import { PageHead, Status } from '../ui/bits'
import { Link } from '../ui/Link'
import { Jump, signed, Tiles } from '../ui/Deep'
import { styles, usePicker } from './Telemetry'

type D = TelDriver & { end: Map<number, number>; pos: Map<number, number>; clean: Lap[]; mid: number; last: number }

/** Lap numbers run behind a safety car, read from race control messages. */
function neutral(s: Session, laps: number) {
  const out: [number, number, string][] = []
  let from: number | null = null, kind = ''
  for (const m of [...s.safety].sort((a, b) => a.lap - b.lap)) {
    if (/DEPLOYED/.test(m.text)) { if (from == null) { from = m.lap; kind = /VIRTUAL|VSC/.test(m.text) ? 'Virtual safety car' : 'Safety car' } }
    else if (/ENDING|IN THIS LAP|WITHDRAWN/.test(m.text) && from != null) { out.push([from, m.lap + 1, kind]); from = null }
  }
  if (from != null) out.push([from, laps, kind])
  return out
}

function work(s: Session) {
  const laps = Math.max(...s.drivers.flatMap((d) => d.laps.map((l) => l.n))), slow = neutral(s, laps)
  const quiet = (n: number) => !slow.some(([a, b]) => n >= a && n <= b)
  const ds: D[] = s.drivers.map((d) => {
    const end = new Map<number, number>()
    d.laps.forEach((l, i) => { const next = d.laps[i + 1]?.at; if (l.at != null && l.t) end.set(l.n, l.at + l.t); else if (next != null) end.set(l.n, next) })
    const ok = d.laps.filter((l, i) => l.t && l.n > 1 && !l.out && !d.laps[i + 1]?.out && quiet(l.n)), m = median(ok.map((l) => l.t!))
    const clean = ok.filter((l) => l.t! < m * 1.04)
    return { ...d, end, pos: new Map(), clean, mid: median(clean.map((l) => l.t!)), last: Math.max(0, ...end.keys()) }
  })
  for (let n = 1; n <= laps; n++) ds.filter((d) => d.end.has(n)).sort((a, b) => a.end.get(n)! - b.end.get(n)!).forEach((d, i) => d.pos.set(n, i + 1))
  ds.sort((a, b) => b.last - a.last || (a.end.get(a.last) ?? 0) - (b.end.get(b.last) ?? 0))
  return { laps, slow, ds }
}

function Stints({ d, laps }: { d: D; laps: number }) {
  const g: Lap[][] = []
  for (const l of d.laps) { const p = g.at(-1); if (p && p[0].stint === l.stint) p.push(l); else g.push([l]) }
  return <div className="stints">{g.map((q, i) => {
    const ok = d.clean.filter((l) => l.stint === q[0].stint), t = `${q[0].tyre?.toLowerCase() ?? 'unknown tyre'}, laps ${q[0].n} to ${q.at(-1)!.n}${ok.length ? `, typical lap ${lapTime(median(ok.map((l) => l.t!)))}` : ''}`
    return <span key={i} tabIndex={0} data-tip={t} aria-label={t} style={{ width: `${(q.length / laps) * 100}%`, background: TYRE[q[0].tyre ?? ''] ?? '#77776f' }}>{q.length > 2 && `${q[0].tyre?.[0] ?? '?'}${q.length}`}</span>
  })}</div>
}

/** Seconds lost per lap of tyre age, comparing each lap with others of the same stint. */
function wear(ds: D[], fuel: number) {
  const by: Record<string, { x: number[]; y: number[]; n: number }> = {}
  for (const d of ds) for (const st of new Set(d.clean.map((l) => l.stint))) {
    const q = d.clean.filter((l) => l.stint === st && l.age != null)
    if (q.length < 6 || !q[0].tyre) continue
    // Cars get faster as fuel burns off, so add that gain back first.
    const y = q.map((l) => l.t! + fuel * l.n), my = median(y), mx = q.reduce((a, l) => a + l.age!, 0) / q.length, b = (by[q[0].tyre] ??= { x: [], y: [], n: 0 })
    q.forEach((l, i) => { if (Math.abs(y[i] - my) < 1.5) { b.x.push(l.age! - mx); b.y.push(y[i] - my) } }); b.n++
  }
  return Object.entries(by).map(([tyre, b]) => ({ tyre, stints: b.n, laps: b.x.length, slope: b.x.reduce((a, x, i) => a + x * b.y[i], 0) / b.x.reduce((a, x) => a + x * x, 0) })).filter((r) => r.laps >= 25)
}

function Spread({ ds, on, flip }: { ds: D[]; on: number[]; flip: (n: number) => void }) {
  const list = ds.filter((d) => d.clean.length > 7).sort((a, b) => a.mid - b.mid), [ref, w] = useWidth<HTMLDivElement>()
  if (!list.length) return null
  const q = (a: number[], f: number) => a[Math.round((a.length - 1) * f)], lo = Math.min(...list.map((d) => Math.min(...d.clean.map((l) => l.t!)))), hi = Math.max(...list.map((d) => q(d.clean.map((l) => l.t!).sort((a, b) => a - b), 0.95)))
  const X = (t: number) => 54 + ((t - lo) / (hi - lo)) * (w - 130)
  return <div ref={ref} className="spread">{w > 0 && list.map((d) => { const a = d.clean.map((l) => l.t!).sort((x, y) => x - y); return (
    <button key={d.number} aria-pressed={on.includes(d.number)} onClick={() => flip(d.number)} title={`${d.name}: middle half of laps ${lapTime(q(a, .25))} to ${lapTime(q(a, .75))}`}>
      <svg width={w} height={24} aria-hidden><text x={0} y={17} className="end">{d.code}</text><line x1={X(q(a, .05))} x2={X(q(a, .95))} y1={12} y2={12} stroke={d.color} strokeWidth={2} opacity={.6} /><rect x={X(q(a, .25))} width={Math.max(3, X(q(a, .75)) - X(q(a, .25)))} y={5} height={14} rx={3} fill={d.color} /><line x1={X(d.mid)} x2={X(d.mid)} y1={2} y2={22} stroke="#0f1010" strokeWidth={3} /><text x={w - 66} y={17}>{lapTime(d.mid)}</text></svg>
    </button>) })}</div>
}

/** Every lap of every driver as one coloured cell: green is quicker than the field on that lap, red is slower. */
function Heat({ ds, laps, slow, cur, setCur }: { ds: D[]; laps: number; slow: [number, number, string][]; cur: number | null; setCur: (n: number | null) => void }) {
  const [box, w] = useWidth<HTMLDivElement>(), cv = useRef<HTMLCanvasElement>(null), [row, setRow] = useState<number | null>(null)
  const mid = useMemo(() => Array.from({ length: laps + 1 }, (_, n) => median(ds.flatMap((d) => d.clean.filter((l) => l.n === n).map((l) => l.t!)))), [ds, laps])
  const H = 20, L = 46, cw = (w - L) / laps
  useEffect(() => {
    const c = cv.current; if (!c || w < 50) return
    const r = Math.min(2, devicePixelRatio), g = c.getContext('2d')!; c.width = w * r; c.height = (ds.length * H + 18) * r; g.scale(r, r); g.font = '650 12px "Archivo Variable", sans-serif'
    ds.forEach((d, i) => {
      g.fillStyle = '#f1efe9'; g.fillText(d.code, 0, i * H + 15)
      for (const l of d.laps) { const ok = d.clean.includes(l) && mid[l.n], v = ok ? Math.max(-1, Math.min(1, (l.t! - mid[l.n]) / 1.5)) : 0
        g.fillStyle = !ok ? (l.out ? '#5a5c5e' : '#232526') : v < 0 ? `rgb(${40 + 20 * (1 + v)} ${70 - v * 130} ${66 - v * 44})` : `rgb(${60 + v * 195} ${70 - v * 21} ${66 - v * 34})`
        g.fillRect(L + (l.n - 1) * cw, i * H + 1, Math.max(1, cw - 1), H - 2) }
    })
    g.fillStyle = '#ffd012'; slow.forEach(([a, b]) => g.fillRect(L + (a - 1) * cw, ds.length * H + 1, (Math.min(b, laps) - a + 1) * cw, 3))
    g.fillStyle = '#a3a29b'; g.font = '500 12px "Archivo Variable", sans-serif'; for (let n = 10; n <= laps; n += 10) g.fillText(String(n), L + (n - 1) * cw, ds.length * H + 16)
  }, [w, ds, laps, mid, cw, slow])
  const d = row == null ? null : ds[row], n = cur == null ? null : Math.round(cur), l = d && d.laps.find((q) => q.n === n)
  const at = (e: React.PointerEvent) => { const r = e.currentTarget.getBoundingClientRect(), x = Math.ceil((e.clientX - r.left - L) / cw), y = Math.floor((e.clientY - r.top) / H); if (x >= 1 && x <= laps && y >= 0 && y < ds.length) { setCur(x); setRow(y) } }
  return <div ref={box} className="heat"><p className="say" aria-live="off">{d && n ? l ? <><b>{d.name}</b>, lap {n}: {lapTime(l.t)}{d.clean.includes(l) && mid[n] ? `, ${signed(l.t! - mid[n], 2)} s against the field` : l.out ? ', out of the pits' : ''}{l.tyre && `, ${l.tyre.toLowerCase()}${l.age != null ? ` ${l.age} laps old` : ''}`}</> : `${d.name} had no lap ${n}` : 'Point at or tap a cell to read the lap.'}</p>
    <canvas ref={cv} style={{ width: '100%', height: ds.length * H + 18, touchAction: 'pan-y' }} role="img" aria-label="Lap times of every driver compared with the field on each lap" onPointerMove={at} onPointerDown={at} /></div>
}

/** One row per driver with the numbers people argue about after a race. */
function Table({ ds, on, flip }: { ds: D[]; on: number[]; flip: (n: number) => void }) {
  const ok = ds.filter((d) => d.clean.length > 7), rows = ds.map((d) => {
    const t = d.clean.map((l) => l.t!).sort((a, b) => a - b), q = (f: number) => t[Math.round((t.length - 1) * f)], good = t.length > 7
    return { d, mid: good ? d.mid : null, best: Math.min(...d.laps.map((l) => (l.del ? null : l.t) ?? Infinity)), even: good ? (q(.75) - q(.25)) / 2 : null, s: [0, 1, 2].map((k) => (good ? median(d.clean.filter((l) => l.s[k]).map((l) => l.s[k]!)) : NaN)), stops: d.laps.filter((l) => l.out && l.n > 1).length, up: d.pos.get(1) != null ? d.pos.get(1)! - (ds.indexOf(d) + 1) : null, led: [...d.pos.values()].filter((p) => p === 1).length }
  })
  const low = Math.min(...ok.map((d) => d.mid)), fast = Math.min(...rows.map((r) => r.best)), even = Math.min(...rows.map((r) => r.even ?? Infinity)), s = [0, 1, 2].map((k) => Math.min(...rows.map((r) => r.s[k] || Infinity)))
  return <div className="scroll"><table className="ptable figs tboard"><thead><tr><th></th><th>Driver</th><th>Typical lap</th><th>Behind the best</th><th>Sector 1</th><th>Sector 2</th><th>Sector 3</th><th>Fastest lap</th><th>Evenness</th><th>Stops</th><th>Since lap 1</th><th>Laps led</th></tr></thead>
    <tbody>{rows.map((r, i) => <tr key={r.d.number} className={on.includes(r.d.number) ? 'on' : ''}><td>{i + 1}</td><th scope="row"><button onClick={() => flip(r.d.number)}><i className="chip" style={{ background: r.d.color }} />{r.d.name}</button></th><td>{r.mid ? lapTime(r.mid) : '–'}</td><td>{r.mid ? (r.mid === low ? 'Best' : signed(r.mid - low)) : '–'}</td>{r.s.map((v, k) => <td key={k} className={v === s[k] ? 'purple' : ''}>{v ? (v === s[k] ? v.toFixed(3) : signed(v - s[k])) : '–'}</td>)}<td className={r.best === fast ? 'purple' : ''}>{isFinite(r.best) ? lapTime(r.best) : '–'}</td><td className={r.even === even ? 'purple' : ''}>{r.even ? '± ' + r.even.toFixed(2) + ' s' : '–'}</td><td>{r.stops}</td><td className={r.up ? (r.up > 0 ? 'good' : 'bad') : ''}>{r.up == null ? '–' : r.up > 0 ? `▲ ${r.up}` : r.up < 0 ? `▼ ${-r.up}` : 'Same'}</td><td>{r.led || ''}</td></tr>)}</tbody></table></div>
}

function Race({ s, year }: { s: Session; year: number }) {
  const { laps, slow, ds } = useMemo(() => work(s), [s])
  const [on, setOn] = useState<number[]>([]), [mode, setMode] = useState<'pos' | 'gap' | 'trace'>('pos'), [cur, setCur] = useState<number | null>(null), [fuel, setFuel] = useState(0.05)
  useEffect(() => { setOn(ds.slice(0, 3).map((d) => d.number)); history.replaceState(history.state, '', `?y=${year}&s=${s.key}`) }, [s, ds, year])
  const flip = (n: number) => setOn(on.includes(n) ? on.filter((x) => x !== n) : [...on, n].slice(-6))
  const st = styles(ds), hot = ds.filter((d) => on.includes(d.number)), hst = styles(hot)
  const lead = ds[0], avg = (lead.end.get(lead.last)! - (lead.laps[0].at ?? 0)) / lead.last
  const series: Series[] = ds.map((d, i) => ({ id: d.code, ...st[i], faint: !on.includes(d.number), pts: [...d.pos].map(([n, p]) => {
    const first = Math.min(...ds.map((o) => o.end.get(n) ?? Infinity))
    return [n, mode === 'pos' ? p : mode === 'gap' ? d.end.get(n)! - first : lead.laps[0].at! + avg * n - d.end.get(n)!] as [number, number]
  }) })).filter((q) => q.pts.length)
  const seen = series.filter((q) => !q.faint).flatMap((q) => q.pts.map((p) => p[1]!))
  const y: [number, number] = mode === 'pos' ? [1, ds.length] : mode === 'gap' ? [0, Math.max(10, ...seen) * 1.05] : seen.length ? [Math.min(...seen) - 3, Math.max(...seen) + 3] : [-60, 20]
  const pace = hot.map((d, i): Series => ({ id: d.code, ...hst[i], dots: true, pts: d.laps.map((l) => [l.n, d.clean.includes(l) ? l.t : null] as [number, number | null]) }))
  const all = hot.flatMap((d) => d.clean.map((l) => l.t!))
  const stops = ds.flatMap((d) => d.laps.flatMap((l, i) => { const a = d.laps[i - 1]; return l.out && a?.t && l.t && l.n > 1 ? [{ d, lap: a.n, lost: a.t + l.t - 2 * d.mid, from: a.tyre, to: l.tyre, sc: slow.some(([p, q]) => a.n >= p && a.n <= q) }] : [] })).filter((q) => q.lost > 5 && q.lost < 120).sort((a, b) => a.lost - b.lost)
  const sum = useMemo(() => {
    const quick = ds.flatMap((d) => d.laps.filter((l) => l.t && !l.del).map((l) => ({ d, l }))).sort((a, b) => a.l.t! - b.l.t!)[0], pace = ds.filter((d) => d.clean.length > 7).sort((a, b) => a.mid - b.mid)
    const led = Array.from({ length: laps }, (_, i) => ds.find((d) => d.pos.get(i + 1) === 1)?.number), swaps = led.filter((n, i) => i && n !== led[i - 1]).length
    const gain = ds.map((d, i) => ({ d, up: (d.pos.get(1) ?? 0) - i - 1 })).filter((x) => x.d.pos.has(1)).sort((a, b) => b.up - a.up)[0], second = ds[1]
    const gap = second && second.last === ds[0].last ? second.end.get(second.last)! - ds[0].end.get(ds[0].last)! : null
    return [['First on the road', ds[0].code, gap != null ? `${gap.toFixed(3)} s ahead of ${second.code}` : ds[0].name, ds[0].color], ['Fastest lap', lapTime(quick.l.t), `${quick.d.name}, lap ${quick.l.n}`, quick.d.color],
      ...(pace[0] ? [['Best race pace', pace[0].code, pace[1] ? `${(pace[1].mid - pace[0].mid).toFixed(3)} s a lap up on ${pace[1].code}` : '', pace[0].color]] : []), ['Lead changes', swaps, 'Counted at the line, stops included'], ...(gain?.up > 0 ? [['Biggest climb', `+${gain.up}`, `${gain.d.name}, since lap one`, gain.d.color]] : []), ['Pit stops', ds.reduce((a, d) => a + d.laps.filter((l) => l.out && l.n > 1).length, 0), 'Whole field']] as import('../ui/Deep').Tile[]
  }, [ds, laps])
  const wr = wear(ds, fuel), peak = Math.max(0.05, ...wr.map((r) => Math.abs(r.slope)))
  const say = (f: (d: D, n: number) => string) => (v: number) => { const n = Math.round(v); return <><span>Lap {n}</span>{hot.map((d) => <span key={d.number}><i className="chip" style={{ background: d.color }} />{d.code} {f(d, n)}</span>)}</> }
  const code = (t: string | null) => t ? <span className={'tyre t-' + t} title={t.toLowerCase()}><b>{t[0]}</b></span> : '–'
  return (
    <>
      <p className="lede">{s.year} {s.place}, {laps} laps. {s.track != null && `Track ${s.track}°, ${s.rain ? 'some rain' : 'dry'}.`} {slow.length ? `Shaded laps ran behind a safety car.` : 'No safety car.'}</p>
      <Tiles of={sum} />
      <Jump to={[['chart', 'Race chart'], ['table', 'Every driver'], ['heat', 'Lap by lap'], ['tyres', 'Tyres'], ['pace', 'Lap times'], ['pits', 'Wear and stops']]} />
      <div className="pickrow" role="group" aria-label="Highlight drivers">{ds.map((d) => <button key={d.number} aria-pressed={on.includes(d.number)} style={{ '--team': d.color } as React.CSSProperties} onClick={() => flip(d.number)}>{d.code}</button>)}</div>
      <div className="bandhead" id="chart"><h2>{mode === 'pos' ? 'Position' : mode === 'gap' ? 'Gap to the leader' : 'Race trace'}</h2>
        <div className="tabs" role="group" aria-label="Chart">{([['pos', 'Position'], ['gap', 'Gap'], ['trace', 'Trace']] as const).map(([k, n]) => <button key={k} aria-pressed={mode === k} onClick={() => setMode(k)}>{n}</button>)}</div></div>
      <Plot title={mode === 'pos' ? 'Place at the end of each lap' : mode === 'gap' ? 'Seconds behind the leader' : `Seconds ahead of a car lapping at the ${lead.code} average`} series={series} x={[1, laps]} y={y} invert={mode !== 'trace'} height={420} labels bands={slow} cursor={cur} onCursor={setCur} fmtX={(v) => 'Lap ' + v} yTicks={mode === 'pos' ? 20 : 6} zero={mode === 'trace'}
        tip={say((d, n) => { const q = series.find((x) => x.id === d.code)?.pts.find((p) => p[0] === n)?.[1]; return q == null ? 'out' : mode === 'pos' ? 'P' + q : (q >= 0 ? '+' : '−') + Math.abs(q).toFixed(1) })} />
      <section className="band" id="table"><h2>Every driver</h2><Table ds={ds} on={on} flip={flip} /><p className="note">Typical lap and sectors are medians of clean laps. Evenness is half the spread of the middle half of those laps, so smaller is steadier. Places are counted from the end of lap one. Best values are purple.</p></section>
      <section className="band" id="heat"><h2>Lap by lap</h2><Heat ds={ds} laps={laps} slow={slow} cur={cur} setCur={setCur} /><p className="heatkey"><span>1.5 s quicker</span><i /><span>1.5 s slower than the middle of the field</span></p></section>
      <div className="band" id="tyres"><h2>Tyre stints</h2>
        <ol className="stintlist">{ds.map((d, i) => <li key={d.number}><b>{i + 1}</b><span><i className="chip" style={{ background: d.color }} />{d.code}</span><Stints d={d} laps={laps} /></li>)}</ol>
        <p className="keys">{Object.entries(TYRE).filter(([k]) => ds.some((d) => d.laps.some((l) => l.tyre === k))).map(([k, c]) => <span className="key" key={k}><i className="chip" style={{ background: c }} />{k[0] + k.slice(1).toLowerCase()}</span>)}</p>
        <p className="note">Order is on track at the last completed lap, before any penalties.</p></div>
      {all.length > 5 && <div className="band" id="pace"><h2>Lap times</h2><Plot title="Clean laps of the highlighted drivers" series={pace} x={[1, laps]} y={[Math.min(...all) - .3, Math.max(...all) + .3]} height={320} labels bands={slow} cursor={cur} onCursor={setCur} fmtY={(v) => lapTime(v).slice(0, -2)} fmtX={(v) => 'Lap ' + v} tip={say((d, n) => lapTime(d.laps.find((l) => l.n === n)?.t))} note="Lap one, pit laps, safety car laps and laps over 4% slower than the driver's middle lap are left out." /></div>}
      <div className="split band" id="pits">
        <div><h2>Pace spread</h2><Spread ds={ds} on={on} flip={flip} /><p className="note">Block: middle half of clean laps, with the median marked. Traffic, tyres and fuel are not removed.</p></div>
        <div><h2>Tyre wear</h2>
          {wr.length ? <ul className="factors">{wr.map((r) => <li key={r.tyre}><span>{r.tyre[0] + r.tyre.slice(1).toLowerCase()}, {r.stints} stints</span><span className="axis"><i className={r.slope < 0 ? 'up' : 'down'} style={{ width: `${(Math.abs(r.slope) / peak) * 50}%` }} /></span><b>{r.slope >= 0 ? '+' : '−'}{Math.abs(r.slope).toFixed(3)}</b></li>)}</ul> : <p>Not enough clean laps to measure.</p>}
          <label className="slide">Lap time gained per lap as fuel burns: {fuel.toFixed(3)} s<input type="range" min={0} max={0.1} step={0.005} value={fuel} onChange={(e) => setFuel(+e.target.value)} /></label>
          <p className="note">Seconds lost per lap of tyre age. Fuel and wear happen together, so the answer depends on the fuel figure, which is an assumption you can change.</p>
          <h2 className="gapup">Pit stops</h2>
          <div className="scroll tall" data-lenis-prevent tabIndex={0}><table className="ptable figs"><thead><tr><th>Driver</th><th>Lap</th><th>Tyres</th><th>Time lost</th></tr></thead><tbody>{stops.map((q, i) => <tr key={i}><th scope="row"><i className="chip" style={{ background: q.d.color }} />{q.d.code}</th><td>{q.lap}</td><td>{code(q.from)} {code(q.to)}</td><td>{q.lost.toFixed(1)} s{q.sc && ', safety car'}</td></tr>)}</tbody></table></div>
          <p className="note">In-lap plus out-lap, against two typical laps by the same driver.</p></div>
      </div>
      <p><Link className="slant" href={`/telemetry?y=${year}&s=${s.key}`}>Open this race in telemetry</Link></p>
    </>
  )
}

export default function Strategy() {
  const { year, id, ui, error } = usePicker(true)
  const { data: s, error: bad } = useApi<Session>(id ? `/telemetry/session/${id}` : null)
  return (
    <>
      <PageHead title="Race pace"><p>Positions, gaps, tyre stints and wear for every race and sprint since 2023.</p><div className="controls">{ui}</div></PageHead>
      <section className="wrap">{bad || error ? <Status error={bad ?? error} what="this race" /> : !s ? <Status what="the race. The first time takes a few seconds" /> : <Race key={s.key} s={s} year={year!} />}</section>
    </>
  )
}
