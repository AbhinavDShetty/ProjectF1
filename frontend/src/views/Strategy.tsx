'use client'
import { useEffect, useMemo, useState } from 'react'
import { lapTime, useApi } from '../api'
import { Lap, median, Session, TelDriver, TYRE } from '../lib/tel'
import Plot, { Key, Series, useWidth } from '../ui/Plot'
import { PageHead, Status } from '../ui/bits'
import { Link } from '../ui/Link'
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
  const wr = wear(ds, fuel), peak = Math.max(0.05, ...wr.map((r) => Math.abs(r.slope)))
  const say = (f: (d: D, n: number) => string) => (v: number) => { const n = Math.round(v); return <><span>Lap {n}</span>{hot.map((d) => <span key={d.number}><i className="chip" style={{ background: d.color }} />{d.code} {f(d, n)}</span>)}</> }
  const code = (t: string | null) => t ? <span className={'tyre t-' + t} title={t.toLowerCase()}><b>{t[0]}</b></span> : '–'
  return (
    <>
      <p className="lede">{s.year} {s.place}, {laps} laps. {s.track != null && `Track ${s.track}°, ${s.rain ? 'some rain' : 'dry'}.`} {slow.length ? `Shaded laps ran behind a safety car.` : 'No safety car.'}</p>
      <div className="pickrow" role="group" aria-label="Highlight drivers">{ds.map((d) => <button key={d.number} aria-pressed={on.includes(d.number)} style={{ '--team': d.color } as React.CSSProperties} onClick={() => flip(d.number)}>{d.code}</button>)}</div>
      <div className="bandhead"><h2>{mode === 'pos' ? 'Position' : mode === 'gap' ? 'Gap to the leader' : 'Race trace'}</h2>
        <div className="tabs" role="group" aria-label="Chart">{([['pos', 'Position'], ['gap', 'Gap'], ['trace', 'Trace']] as const).map(([k, n]) => <button key={k} aria-pressed={mode === k} onClick={() => setMode(k)}>{n}</button>)}</div></div>
      <Plot title={mode === 'pos' ? 'Place at the end of each lap' : mode === 'gap' ? 'Seconds behind the leader' : `Seconds ahead of a car lapping at the ${lead.code} average`} series={series} x={[1, laps]} y={y} invert={mode !== 'trace'} height={420} labels bands={slow} cursor={cur} onCursor={setCur} fmtX={(v) => 'Lap ' + v} yTicks={mode === 'pos' ? 20 : 6} zero={mode === 'trace'}
        tip={say((d, n) => { const q = series.find((x) => x.id === d.code)?.pts.find((p) => p[0] === n)?.[1]; return q == null ? 'out' : mode === 'pos' ? 'P' + q : (q >= 0 ? '+' : '−') + Math.abs(q).toFixed(1) })} />
      <div className="band"><h2>Tyre stints</h2>
        <ol className="stintlist">{ds.map((d, i) => <li key={d.number}><b>{i + 1}</b><span><i className="chip" style={{ background: d.color }} />{d.code}</span><Stints d={d} laps={laps} /></li>)}</ol>
        <p className="keys">{Object.entries(TYRE).filter(([k]) => ds.some((d) => d.laps.some((l) => l.tyre === k))).map(([k, c]) => <span className="key" key={k}><i className="chip" style={{ background: c }} />{k[0] + k.slice(1).toLowerCase()}</span>)}</p>
        <p className="note">Order is on track at the last completed lap, before any penalties.</p></div>
      {all.length > 5 && <div className="band"><h2>Lap times</h2><Plot title="Clean laps of the highlighted drivers" series={pace} x={[1, laps]} y={[Math.min(...all) - .3, Math.max(...all) + .3]} height={320} labels bands={slow} cursor={cur} onCursor={setCur} fmtY={(v) => lapTime(v).slice(0, -2)} fmtX={(v) => 'Lap ' + v} tip={say((d, n) => lapTime(d.laps.find((l) => l.n === n)?.t))} note="Lap one, pit laps, safety car laps and laps over 4% slower than the driver's middle lap are left out." /></div>}
      <div className="split band">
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
