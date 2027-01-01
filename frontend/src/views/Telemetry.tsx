'use client'
import { useEffect, useMemo, useState } from 'react'
import { day, get, lapTime, useApi, useLast } from '../api'
import { corners, driven, fit, pin, forces, median, read, Session, TYRE, TelDriver, Trace, Weekend } from '../lib/tel'
import Plot, { Key, Series, useWidth } from '../ui/Plot'
import Select from '../ui/Select'
import { PageHead, Status } from '../ui/bits'
import { Link } from '../ui/Link'
import { Jump, signed, Tiles } from '../ui/Deep'

type Chosen = { number: number; lap: number }
export const best = (d: TelDriver) => d.laps.filter((l) => l.t && l.at != null && !l.out && !l.del).sort((a, b) => a.t! - b.t!)[0]
/** Colour per driver, dashed when a chosen team-mate already uses it. */
export const styles = (ds: { color: string }[]) => ds.map((d, i) => ({ color: d.color, dash: ds.slice(0, i).some((x) => x.color === d.color) }))

const YEARS = Array.from({ length: new Date().getFullYear() - 2022 }, (_, i) => new Date().getFullYear() - i)

/** Year, weekend and session pickers, shared by the telemetry and race pace pages. */
export function usePicker(races: boolean) {
  const [year, setYear] = useState<number | null>(null), [key, setKey] = useState<number | null>(null), [boot, setBoot] = useState(false)
  useEffect(() => {
    const q = new URLSearchParams(location.search)
    setYear(+(q.get('y') ?? 0) || YEARS[0]); setKey(+(q.get('s') ?? 0) || null); setBoot(true)
  }, [])
  const ev = useApi<Weekend[]>(boot ? `/telemetry/events/${year}` : null)
  const list = useMemo(() => (ev.data ?? []).map((w) => ({ ...w, sessions: w.sessions.filter((s) => !races || s.race) })).filter((w) => w.sessions.length), [ev.data, races])
  // A new season has nothing to show yet, so fall back to the one before.
  useEffect(() => { if (ev.data && !list.length && year! > 2023) setYear(year! - 1) }, [ev.data, list, year])
  const main = (w: Weekend) => (races ? w.sessions.at(-1)! : w.sessions.find((s) => s.name === 'Qualifying') ?? w.sessions.at(-1)!)
  const week = list.find((w) => w.sessions.some((s) => s.key === key)) ?? list[0]
  const id = !week ? null : week.sessions.some((s) => s.key === key) ? key! : main(week).key
  const ui = <>
    <Select label="Season" value={year} onChange={(y) => { setYear(y); setKey(null) }} options={YEARS.map((y) => ({ value: y, label: String(y) }))} />
    <Select label="Weekend" value={week?.key ?? null} onChange={(k) => setKey(main(list.find((w) => w.key === k)!).key)} options={list.map((w) => ({ value: w.key, label: w.place, hint: day(w.sessions.at(-1)!.date) }))} />
    <Select label="Session" value={id} onChange={setKey} options={(week?.sessions ?? []).map((s) => ({ value: s.key, label: s.name }))} />
  </>
  return { year, id, ui, error: ev.error }
}

function TrackDelta({ laps, ds, cursor, len }: { laps: Trace[]; ds: TelDriver[]; cursor: number | null; len: number }) {
  const a = laps[0], st = styles(ds), N = 25
  const g = useMemo(() => {
    const x0 = Math.min(...a.x), x1 = Math.max(...a.x), y0 = Math.min(...a.y), y1 = Math.max(...a.y), k = 560 / Math.max(x1 - x0, y1 - y0)
    return { X: (x: number) => 20 + (x - x0) * k, Y: (y: number) => 20 + (y1 - y) * k, w: (x1 - x0) * k + 40, h: (y1 - y0) * k + 40 }
  }, [a])
  const parts = useMemo(() => Array.from({ length: N }, (_, i) => {
    const p = (i / N) * len, q = ((i + 1) / N) * len
    const t = laps.map((l) => read(l.d, l.t, q) - read(l.d, l.t, p)), who = t.indexOf(Math.min(...t))
    let d = ''
    for (let j = 0; j <= 14; j++) { const s = p + ((q - p) * j) / 14; d += `${j ? 'L' : 'M'}${g.X(read(a.d, a.x, s)).toFixed(1)} ${g.Y(read(a.d, a.y, s)).toFixed(1)}` }
    return { who, d }
  }), [laps, len, g, a])
  const wins = ds.map((_, i) => parts.filter((p) => p.who === i).length)
  return (
    <figure className="dmap">
      <figcaption><b>Who is faster where</b></figcaption>
      <svg viewBox={`0 0 ${g.w} ${g.h}`} role="img" aria-label={`Track split into ${N} parts. ${ds.map((d, i) => `${d.code} fastest in ${wins[i]}`).join(', ')}.`}>
        {parts.map((p, i) => <path key={i} d={p.d} stroke={st[p.who].color} strokeDasharray={st[p.who].dash ? '7 5' : undefined}><title>{`Part ${i + 1}: ${ds[p.who].code} fastest`}</title></path>)}
        {cursor != null && <circle cx={g.X(read(a.d, a.x, cursor))} cy={g.Y(read(a.d, a.y, cursor))} r={8} className="here" />}
      </svg>
      <p className="keys">{ds.map((d, i) => <Key key={d.number} {...st[i]}>{d.code} fastest in {wins[i]} of {N}</Key>)}</p>
    </figure>
  )
}

/** Grip circle: cornering force across, braking and acceleration up and down. */
function Grip({ laps, ds }: { laps: Trace[]; ds: TelDriver[] }) {
  const f = useMemo(() => laps.map(forces), [laps]), st = styles(ds), [ref, w] = useWidth<HTMLDivElement>()
  const S = Math.min(w, 420), c = S / 2, k = (S / 2 - 16) / 6
  return (
    <figure className="dmap" ref={ref}>
      <figcaption><b>Grip used, in g</b></figcaption>
      {w > 0 && <svg width={S} height={S} role="img" aria-label="Scatter of cornering force against braking and acceleration">
        {[2, 4, 6].map((r) => <g key={r}><circle cx={c} cy={c} r={r * k} className="ringline" /><text x={c + 4} y={c - r * k + 13}>{r}</text></g>)}
        <text x={c + 4} y={S - 4}>Braking</text><text x={c + 22} y={13}>Accelerating</text>
        {f.map((q, i) => q.lat.map((l, j) => <circle key={i + '-' + j} cx={c + Math.max(-6, Math.min(6, l)) * k} cy={c - Math.max(-6, Math.min(6, q.long[j])) * k} r={2} fill={st[i].dash ? 'none' : st[i].color} stroke={st[i].color} opacity={.75} />))}
      </svg>}
      <p className="note">Worked out from speed and position, sampled about four times a second, so short peaks are softened.</p>
    </figure>
  )
}

/** Time won and lost in each part of the lap, against the reference. Pick a bar to zoom in. */
function Swing({ laps, names, st, len, turns, onZoom }: { laps: Trace[]; names: string[]; st: { color: string }[]; len: number; turns: number[]; onZoom: (z: [number, number]) => void }) {
  const [k, setK] = useState(1), me = Math.min(k, laps.length - 1), a = laps[0], b = laps[me]
  // Cut the lap halfway between corners, so every part holds one corner and the straights around it.
  const cuts = [0, ...turns.slice(1).map((t, i) => (t + turns[i]) / 2), len]
  const parts = cuts.slice(1).map((q, i) => { const p = cuts[i], t = (l: Trace) => read(l.d, l.t, q) - read(l.d, l.t, p), low = (l: Trace) => Math.min(...l.v.filter((_, j) => l.d[j] >= p && l.d[j] <= q)); return { p, q, dt: t(b) - t(a), dv: low(b) - low(a) } })
  const max = Math.max(0.02, ...parts.map((x) => Math.abs(x.dt))), order = parts.map((x, i) => ({ ...x, i })).sort((x, y) => x.dt - y.dt), won = order[0], lost = order.at(-1)!
  const ideal = cuts.slice(1).reduce((sum, q, i) => sum + Math.min(...laps.map((l) => read(l.d, l.t, q) - read(l.d, l.t, cuts[i]))), 0), quick = Math.min(...laps.map((l) => l.t.at(-1)!))
  return (
    <div>
      {laps.length > 2 && <div className="tabs" role="group" aria-label="Lap to compare">{names.slice(1).map((n, i) => <button key={n} aria-pressed={me === i + 1} onClick={() => setK(i + 1)}>{n}</button>)}</div>}
      <p className="say">{names[me]} {won.dt < 0 ? <>gains most around corner {won.i + 1} (<b className="good">{signed(won.dt)} s</b>)</> : 'gains nowhere'}{lost.dt > 0 && <> and loses most around corner {lost.i + 1} (<b className="bad">{signed(lost.dt)} s</b>)</>}, compared with {names[0]}.</p>
      <ol className="swing">{parts.map((x, i) => <li key={i}><button onClick={() => onZoom([Math.round(x.p), Math.round(x.q)])} aria-label={`Corner ${i + 1}, ${signed(x.dt)} seconds. Zoom in.`}><span>{i + 1}</span><i className="axis"><i className={x.dt < 0 ? 'up' : 'down'} style={{ width: `${(Math.abs(x.dt) / max) * 50}%`, background: x.dt < 0 ? st[me].color : st[0].color }} /></i><b>{signed(x.dt)}</b><small>{signed(x.dv, 0)} km/h</small></button></li>)}</ol>
      <p className="note">Each row holds one corner and half the straight on both sides. The last column compares the slowest speed. The best part from each chosen lap, added up, gives {lapTime(ideal)}, which is {(quick - ideal).toFixed(3)} s quicker than the best of them.</p>
    </div>
  )
}

/** Everyone's best lap in the session. A row adds that lap to the charts. */
function Board({ field, on, add }: { field: TelDriver[]; on: number[]; add: (d: TelDriver) => void }) {
  const rows = field.map((d) => ({ d, l: best(d), trap: Math.max(0, ...d.laps.map((l) => l.trap ?? 0)) })), top = rows[0].l.t!, s = [0, 1, 2].map((k) => Math.min(...rows.map((r) => r.l.s[k] ?? Infinity))), trap = Math.max(...rows.map((r) => r.trap))
  return <div className="scroll"><table className="ptable figs tboard"><thead><tr><th></th><th>Driver</th><th>Best lap</th><th>Gap</th><th>Sector 1</th><th>Sector 2</th><th>Sector 3</th><th>Speed trap</th><th>Tyre</th><th>Laps</th><th></th></tr></thead>
    <tbody>{rows.map(({ d, l, trap: v }, i) => <tr key={d.number} className={on.includes(d.number) ? 'on' : ''}><td>{i + 1}</td><th scope="row"><i className="chip" style={{ background: d.color }} />{d.name}</th><td>{lapTime(l.t)}</td><td>{i ? signed(l.t! - top) : 'Fastest'}</td>{[0, 1, 2].map((k) => <td key={k} className={l.s[k] === s[k] ? 'purple' : ''}>{l.s[k]?.toFixed(3) ?? '–'}</td>)}<td className={v && v === trap ? 'purple' : ''}>{v ? Math.round(v) + ' km/h' : '–'}</td><td>{l.tyre ? <><i className="chip" style={{ background: TYRE[l.tyre] ?? '#77776f' }} />{l.tyre[0] + l.tyre.slice(1).toLowerCase()}</> : '–'}</td><td>{d.laps.length}</td><td>{!on.includes(d.number) && <button className="mini" onClick={() => add(d)}>Compare</button>}</td></tr>)}</tbody></table></div>
}

function Lab({ s, year }: { s: Session; year: number }) {
  const field = useMemo(() => s.drivers.filter(best).sort((a, b) => best(a).t! - best(b).t!), [s])
  const [sel, setSel] = useState<Chosen[]>([])
  const [laps, setLaps] = useState<Record<string, Trace | string>>({})
  const [cur, setCur] = useState<number | null>(null)
  const [zoom, setZoom] = useState<[number, number] | null>(null)
  useEffect(() => {
    const q = new URLSearchParams(location.search)
    const asked = +(q.get('s') ?? 0) === s.key ? (q.get('d') ?? '').split(',').map((x) => x.split('-').map(Number)).filter(([n, l]) => field.some((d) => d.number === n && d.laps.some((x) => x.n === l && x.t))).map(([number, lap]) => ({ number, lap })) : []
    setSel(asked.length ? asked.slice(0, 4) : field.slice(0, 2).map((d) => ({ number: d.number, lap: best(d).n }))); setZoom(null); setCur(null)
  }, [s, field])
  useEffect(() => { if (sel.length) history.replaceState(history.state, '', `?y=${year}&s=${s.key}&d=${sel.map((c) => `${c.number}-${c.lap}`).join(',')}`) }, [sel, s, year])
  const id = (c: Chosen) => `${s.key}/${c.number}/${c.lap}`
  useEffect(() => {
    for (const c of sel) if (!(id(c) in laps)) {
      setLaps((m) => ({ ...m, [id(c)]: 'wait' }))
      get<Trace>(`/telemetry/lap/${id(c)}`).then((t) => setLaps((m) => ({ ...m, [id(c)]: t })), (e: Error) => setLaps((m) => ({ ...m, [id(c)]: 'error:' + e.message })))
    }
  }, [sel]) // eslint-disable-line react-hooks/exhaustive-deps
  const who = (c: Chosen) => s.drivers.find((d) => d.number === c.number)!
  const ok = sel.filter((c) => typeof laps[id(c)] === 'object'), bad = sel.filter((c) => typeof laps[id(c)] === 'string' && (laps[id(c)] as string).startsWith('error'))
  const sig = ok.map(id).join()
  const view = useMemo(() => {
    if (!ok.length) return null
    const raw = ok.map((c) => laps[id(c)] as Trace), len = median(raw.map((t) => t.d.at(-1)!))
    const T = pin(raw.map((t) => fit(t, len)), ok.map((c) => who(c).laps.find((l) => l.n === c.lap)!)), ds = ok.map(who), st = styles(ds), turns = corners(T[0])
    // The same driver can be picked twice, so name lines by lap when that happens.
    const names = ok.map((c, i) => ok.filter((o) => o.number === c.number).length > 1 ? `${ds[i].code} ${c.lap}` : ds[i].code)
    const line = (f: (t: Trace, i: number) => number[]): Series[] => T.map((t, i) => { const col = f(t, i); return { id: names[i], ...st[i], pts: t.d.map((d, j) => [d, col[j]] as [number, number]) } })
    const delta = T.slice(1).map((t, i): Series => ({ id: names[i + 1], ...st[i + 1], pts: Array.from({ length: 301 }, (_, j) => { const d = (j / 300) * len; return [d, read(t.d, t.t, d) - read(T[0].d, T[0].t, d)] as [number, number] }) }))
    const holes = T.map((t) => { const out: [number, number][] = []; t.est?.forEach((e, i) => { if (!e) return; const p = out.at(-1); if (p && t.est![i - 1]) p[1] = t.d[i]; else out.push([t.d[i], t.d[i]]) }); return out })
    const f = T.map(forces)
    return { gx: line((_, i) => f[i].long), gy: line((_, i) => f[i].lat), holes, T, len, ds, st, names, turns, delta, v: line((t) => t.v), thr: line((t) => t.thr), brk: line((t) => t.brk), gear: line((t) => t.gear), rpm: line((t) => t.rpm), drs: line((t) => t.drs), f }
  }, [sig]) // eslint-disable-line react-hooks/exhaustive-deps

  const csv = () => {
    const rows = ['driver,lap,time_s,distance_m,speed_kmh,throttle_pct,brake,gear,rpm,drs,x_m,y_m,z_m,estimated']
    view!.T.forEach((t, i) => t.t.forEach((v, j) => rows.push([view!.ds[i].code, ok[i].lap, v, t.d[j].toFixed(1), t.v[j], t.thr[j], t.brk[j], t.gear[j], t.rpm[j], t.drs[j], t.x[j], t.y[j], t.z[j], t.est?.[j] ?? ''].join())))
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' })); a.download = `${s.year}-${s.place}-${s.name}.csv`.replace(/\s+/g, '-').toLowerCase(); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  if (!field.length) return <p className="status">No complete laps were recorded in this session.</p>
  const x: [number, number] = zoom ?? [0, view?.len ?? 1]
  const span = view ? Math.max(0.1, ...view.delta.flatMap((d) => d.pts.map((p) => Math.abs(p[1]!)))) : 1
  const show = (fmt: (t: Trace, d: number, i: number) => string) => (d: number) => view!.T.map((t, i) => <span key={i}><i className="chip" style={{ background: view!.st[i].color }} />{view!.names[i]} {fmt(t, d, i)}</span>)
  const p = { x, cursor: cur, onCursor: setCur }
  return (
    <>
      <div className="lapsel">
        {sel.map((c, i) => { const d = who(c), st = styles(sel.map(who))[i]; return (
          <div key={i} style={{ '--team': st.color } as React.CSSProperties}>
            <Select label={i ? 'Compare with' : 'Reference'} value={c.number} onChange={(n) => setSel(sel.map((o, j) => j === i ? { number: n, lap: best(s.drivers.find((q) => q.number === n)!).n } : o))}
              options={field.map((q) => ({ value: q.number, label: q.name, hint: lapTime(best(q).t) }))} />
            <Select label="Lap" value={c.lap} onChange={(n) => setSel(sel.map((o, j) => j === i ? { ...o, lap: n } : o))}
              options={driven(d.laps).map((l) => ({ value: l.n, label: `Lap ${l.n}${l.n === best(d).n ? ', fastest' : ''}`, hint: `${lapTime(l.t)} ${l.del ? 'deleted' : l.tyre?.[0] ?? ''}` }))} />
            {sel.length > 1 && <button className="mini" onClick={() => setSel(sel.filter((_, j) => j !== i))}>Remove</button>}
          </div>
        ) })}
        {sel.length < 4 && <button className="slant" onClick={() => { const n = field.find((d) => !sel.some((c) => c.number === d.number)) ?? field[0]; setSel([...sel, { number: n.number, lap: best(n).n }]) }}>Add a lap</button>}
      </div>
      {bad.map((c) => <p key={id(c)} className="status" role="alert">No telemetry for {who(c).name}, lap {c.lap}. Try another lap.</p>)}
      {!view ? !bad.length && <Status what="the telemetry" /> : <>
        <Tiles of={view.T.map((t, i) => { const gap = t.t.at(-1)! - view.T[0].t.at(-1)!, l = who(ok[i]).laps.find((q) => q.n === ok[i].lap)!, ref = who(ok[0]).laps.find((q) => q.n === ok[0].lap)!; return [`${view.ds[i].name}, lap ${ok[i].lap}`, lapTime(l.t), `${i ? `${signed((l.t ?? gap) - (ref.t ?? 0))} s, ` : 'Reference, '}top ${Math.max(...t.v).toFixed(0)} km/h, flat out ${share(t.thr, (v) => v > 97)}`, view.st[i].color] })} />
        <Jump to={[['traces', 'Traces'], ...(view.T.length > 1 ? [['swing', 'Time won and lost'] as [string, string]] : []), ['facts', 'Lap facts'], ['corners', 'Corners'], ['field', 'Whole field']]} />
        <div className="controls">
          <Select label="Show" value={zoom ? zoom.join() : ''} onChange={(v) => setZoom(v ? v.split(',').map(Number) as [number, number] : null)}
            options={[{ value: '', label: 'Whole lap' }, ...(zoom ? [{ value: zoom.join(), label: `${zoom[0]} to ${zoom[1]} m` }] : []), ...view.turns.map((t, i) => ({ value: [Math.max(0, t - 260), Math.min(view.len, t + 260)].map(Math.round).join(), label: `Corner ${i + 1}`, hint: `${Math.round(t)} m` }))]} />
          <button className="mini" onClick={csv}>Download as CSV</button>
          <Link className="mini" href={`/strategy?y=${year}&s=${s.key}`} hidden={!s.race}>Race pace</Link>
        </div>
        {view.holes.map((h, i) => h.length > 0 && <p key={i} className="note" role="status">The car sent no data for part of {view.names[i]}'s lap ({h.map(([a, b]) => `${Math.round(a)} to ${Math.round(b)} m`).join(', ')}). Values there are estimates from its position.</p>)}
        <div className="lab" id="traces">
          <div>
            <Plot {...p} title="Speed, km/h" series={view.v} y={[40, 360]} height={260} labels tip={show((t, d) => read(t.d, t.v, d).toFixed(0))} />
            {view.T.length > 1 && <Plot {...p} title={`Time lost to ${view.names[0]}, seconds`} series={view.delta} y={[-span, span]} height={150} zero labels fmtY={(v) => (v > 0 ? '+' : '') + v} tip={(d) => view.T.slice(1).map((t, i) => { const v = read(t.d, t.t, d) - read(view.T[0].d, view.T[0].t, d); return <span key={i}><i className="chip" style={{ background: view.st[i + 1].color }} />{view.names[i + 1]} {v >= 0 ? '+' : '−'}{Math.abs(v).toFixed(3)}</span> })} />}
            <Plot {...p} title="Throttle, %" series={view.thr} y={[0, 100]} height={110} yTicks={2} tip={show((t, d) => read(t.d, t.thr, d).toFixed(0))} />
            <Plot {...p} title="Brake" series={view.brk} y={[0, 1]} height={62} yTicks={1} step fmtY={(v) => (v ? 'On' : 'Off')} tip={show((t, d) => (read(t.d, t.brk, d, true) ? 'on' : 'off'))} />
            <Plot {...p} title="Gear" series={view.gear} y={[1, 8]} height={110} yTicks={7} step tip={show((t, d) => String(read(t.d, t.gear, d, true)))} />
            <Plot {...p} title="Braking and acceleration, g" series={view.gx} y={[-6, 3]} height={130} yTicks={3} zero tip={show((t, d, i) => read(t.d, view.f[i].long, d).toFixed(1))} />
            <Plot {...p} title="Cornering, g" series={view.gy} y={[-6, 6]} height={130} yTicks={3} zero tip={show((t, d, i) => Math.abs(read(t.d, view.f[i].lat, d)).toFixed(1))} />
            <Plot {...p} title="Engine speed, rpm" series={view.rpm} y={[5000, 13000]} height={120} yTicks={3} fmtY={(v) => v / 1000 + 'k'} fmtX={view.T.some((t) => t.drs.some(Boolean)) ? undefined : (v) => v + ' m'} tip={show((t, d) => Math.round(read(t.d, t.rpm, d)).toLocaleString('en-GB'))} />
            {view.T.some((t) => t.drs.some(Boolean)) && <Plot {...p} title="DRS" series={view.drs} y={[0, 1]} height={78} yTicks={1} step fmtY={(v) => (v ? 'Open' : 'Shut')} fmtX={(v) => v + ' m'} />}
            <p className="keys">{view.names.map((n, i) => <Key key={i} {...view.st[i]}>{view.ds[i].name}, lap {ok[i].lap}</Key>)}</p>
            <p className="note">Car data arrives about four times a second. The brake channel only says on or off. {s.year >= 2026 && 'The feed does not report the 2026 movable wings.'}</p>
          </div>
          <aside>
            <TrackDelta laps={view.T} ds={view.ds} cursor={cur} len={view.len} />
            <Grip laps={view.T} ds={view.ds} />
          </aside>
        </div>
        {view.T.length > 1 && view.turns.length > 1 && <section className="band" id="swing"><h2>Time won and lost</h2><Swing laps={view.T} names={view.names} st={view.st} len={view.len} turns={view.turns} onZoom={(z) => { setZoom(z); document.getElementById('traces')?.scrollIntoView({ behavior: 'smooth' }) }} /></section>}
        <div className="split band">
          <div id="facts"><h2>Lap facts</h2><div className="scroll"><table className="ptable figs">
            <thead><tr><th>Measure</th>{view.names.map((n, i) => <th key={i}><i className="chip" style={{ background: view.st[i].color }} />{n}</th>)}</tr></thead>
            <tbody>{([
              ['Lap time', (i) => lapTime(ok[i] && who(ok[i]).laps.find((l) => l.n === ok[i].lap)!.t)],
              ...[0, 1, 2].map((k) => [`Sector ${k + 1}`, (i: number) => who(ok[i]).laps.find((l) => l.n === ok[i].lap)!.s[k]?.toFixed(3) ?? '–'] as [string, (i: number) => string]),
              ['Tyre', (i) => { const l = who(ok[i]).laps.find((q) => q.n === ok[i].lap)!; return l.tyre ? `${l.tyre.toLowerCase()}, ${l.age} ${l.age === 1 ? 'lap' : 'laps'} old` : '–' }],
              ['Top speed', (i) => Math.max(...view.T[i].v).toFixed(0) + ' km/h'], ['Slowest', (i) => Math.min(...view.T[i].v).toFixed(0) + ' km/h'],
              ['Full throttle', (i) => share(view.T[i].thr, (v) => v > 97)], ['Braking', (i) => share(view.T[i].brk, Boolean)], ['Coasting', (i) => share(view.T[i].thr, (v, j) => v < 3 && !view.T[i].brk[j])],
              ['Gear changes', (i) => String(view.T[i].gear.filter((g, j, a) => j && g !== a[j - 1]).length)],
              ['Hardest braking', (i) => Math.abs(Math.min(...view.f[i].long)).toFixed(1) + ' g'], ['Hardest cornering', (i) => Math.max(...view.f[i].lat.map(Math.abs)).toFixed(1) + ' g'],
            ] as [string, (i: number) => string][]).map(([k, f]) => <tr key={k}><th scope="row">{k}</th>{ok.map((_, i) => <td key={i}>{f(i)}</td>)}</tr>)}</tbody>
          </table></div></div>
          <div id="corners"><h2>Corner speeds</h2><div className="scroll"><table className="ptable figs">
            <thead><tr><th>Corner</th><th>At</th>{view.names.map((n, i) => <th key={i}>{n}</th>)}</tr></thead>
            <tbody>{view.turns.map((t, n) => { const m = view.T.map((q) => Math.min(...q.v.filter((_, j) => Math.abs(q.d[j] - t) < 60))), top = Math.max(...m); return <tr key={n}><th scope="row"><button className="mini" onClick={() => setZoom([Math.max(0, t - 260), Math.min(view.len, t + 260)])}>{n + 1}</button></th><td>{Math.round(t)} m</td>{m.map((v, i) => <td key={i} className={m.length > 1 && v === top ? 'peak' : ''}>{v.toFixed(0)}</td>)}</tr> })}</tbody>
          </table></div><p className="note">Lowest speed in km/h, highest in bold. Corners are found from speed drops, so they do not match official turn numbers. Pick one to zoom in.</p></div>
        </div>
        <section className="band" id="field"><h2>Whole field</h2><Board field={field} on={sel.map((c) => c.number)} add={(d) => setSel([...sel.slice(0, 3), { number: d.number, lap: best(d).n }])} /><p className="note">Sectors belong to each driver's best lap, with the quickest in purple. The speed trap is their highest of the session.</p></section>
      </>}
    </>
  )
}
const share = (a: number[], f: (v: number, i: number) => unknown) => Math.round((a.filter(f).length / a.length) * 100) + '%'

export default function Telemetry() {
  const { year, id, ui, error } = usePicker(false)
  const { data: s, error: bad } = useApi<Session>(id ? `/telemetry/session/${id}` : null)
  const old = useLast(s)
  return (
    <>
      <PageHead title="Telemetry"><p>Any lap by any driver since 2023, side by side. Up to four at once.</p><div className="controls">{ui}</div></PageHead>
      <section className="wrap">
        {bad || error ? <Status error={bad ?? error} what="this session" /> : !s || !old ? <Status what="the session. The first time takes a few seconds" /> : <Lab key={s.key} s={s} year={year!} />}
      </section>
    </>
  )
}
