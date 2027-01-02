'use client'
import { MutableRefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { lapTime } from '../api'
import type { LapWorld } from '../lib/lapWorld'
import { VIEWS } from '../lib/driver'
import { read } from '../lib/tel'
import { study } from '../lib/study'
import { LiveData } from './LapStudy'
import { LayerButtons } from './Scene3D'
import { Layers, SECTOR, spans, timeAt, Zones, ZONE } from '../lib/zones'

export type Tick = (t: number, x: { v: number; gear: number; thr: number; brk: boolean; rpm: number; long: number; lat: number; straight: boolean }) => void
export type Ticks = Set<Tick>
export type LapControl = { pace?: number; clock?: number; line?: boolean; /** Index into VIEWS. */ view?: number }

/** True on screens wide enough for the live numbers to sit over the picture. */
export function useWide(q = '(min-width: 1100px) and (min-height: 700px)') {
  const [w, set] = useState(false)
  useEffect(() => { const m = matchMedia(q), f = () => set(m.matches); f(); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [q])
  return w
}

const gap = (d: number) => `${d < 0 ? '−' : '+'}${Math.abs(d).toFixed(3)}`

/** Dashboard over the lap: written straight to the page, so React does not re-render as the car moves. */
export default function LapHud({ world, ticks, set, leave, lead, pick, zones, layers, putLayers }: { world: LapWorld; zones: Zones | null; layers: Layers; putLayers: (l: Layers) => void; ticks: MutableRefObject<Ticks>; set: (o: LapControl) => void; leave: () => void; /** Make another car the solid one. */ lead: (i: number) => void; pick: () => void }) {
  const { run, real, rivals } = world, span = world.span ?? run.time, wide = useWide()
  const [pace, setPace] = useState(1), [play, setPlay] = useState(true), [line, setLine] = useState(true), [full, setFull] = useState(true), [view, setView] = useState(0)
  const box = useRef<HTMLDivElement>(null), bar = useRef<HTMLInputElement>(null), now = useRef(0)
  const st = useMemo(() => study(run, world.path, real), [run, world, real])
  useLayoutEffect(() => {
    const q = (s: string) => box.current!.querySelector(s) as HTMLElement
    const el = { v: q('.hv'), g: q('.hg'), t: q('.ht'), thr: q('.thr'), brk: q('.brk'), rpm: q('.rev i'), dot: q('.gg i'), gf: q('.gf'), aero: q('.aero'), cur: q('.cur') }
    const secs = [...box.current!.querySelectorAll<HTMLElement>('.sec b')], ends = st.sectors.map((s) => s.to / 10)
    const say = (e: HTMLElement, s: string) => { if (e.textContent !== s) e.textContent = s }
    const gaps = [...box.current!.querySelectorAll<HTMLElement>('.rivals em')], count = (a: number[]) => a.map((_, i) => i / 10), times = count(run.s), clocks = (rivals ?? []).map((r) => count(r.lap.s))
    let n = 0
    const tick: Tick = (t, x) => {
      now.current = t
      const i = Math.min(run.v.length - 1, Math.round(t * 10)), lat = st.lat[i], long = st.long[i]
      el.thr.style.transform = `scaleY(${x.thr / 100})`; el.brk.style.transform = `scaleY(${x.brk ? 1 : 0})`
      el.rpm.style.transform = `scaleX(${Math.max(0, Math.min(1, (x.rpm - 5000) / 7500))})`
      el.dot.style.transform = `translate(${-Math.max(-5, Math.min(5, lat)) * 6}px, ${Math.max(-5, Math.min(5, long)) * 6}px)`
      el.cur.style.transform = `translateX(${(t / span) * 100}%)`; say(el.t, lapTime(Math.min(t, run.time)))
      if (n++ % 3) return // text changes about 20 times a second, as fast as anyone can read
      say(el.v, String(Math.round(x.v))); say(el.g, String(x.gear)); say(el.gf, Math.hypot(lat, long).toFixed(1) + ' g'); say(el.aero, x.straight ? 'Wings open' : 'Wings closed')
      if (bar.current && document.activeElement !== bar.current) bar.current.value = String(t)
      if (rivals) { // seconds between the cars at the place the solid one has reached
        const place = read(times, run.s, t)
        gaps.forEach((e, k) => { const r = rivals[k].lap, d = t >= run.time ? r.time - run.time : read(r.s, clocks[k], place) - t; say(e, rivals[k].solid ? '' : gap(d)); e.className = d < 0 ? 'up' : '' })
      }
      ends.forEach((e, k) => say(secs[k], t >= e - 0.05 ? real!.sectors[k]!.toFixed(3) : '–'))
    }
    const all = ticks.current
    all.add(tick)
    return () => { all.delete(tick) }
  }, [run, real, ticks, st, rivals, span])
  const speeds = useMemo(() => {
    const top = Math.max(...run.v, ...(rivals ?? []).flatMap((r) => r.lap.v)), x = (i: number) => ((i / 10 / span) * 1000).toFixed(1), y = (v: number) => (56 - (v / top) * 52).toFixed(1)
    let brake = ''
    run.brk.forEach((b, i) => { if (b && !run.brk[i - 1]) brake += `M${x(i)} 60`; if (b) brake += `H${x(Math.min(i + 1, run.v.length - 1))}` })
    const draw = (v: number[]) => 'M' + v.map((q, i) => `${x(i)} ${y(q)}`).join('L')
    return { path: draw(run.v), brake, others: (rivals ?? []).filter((r) => !r.solid).map((r) => ({ d: draw(r.lap.v), color: r.color })) }
  }, [run, rivals, span])
  // The zones and sector lines again on the bar below, by the time this lap reaches them.
  const bands = useMemo(() => {
    if (!zones) return null
    const k = run.s[run.s.length - 1] / zones.length, x = (m: number) => (timeAt(run, m * k) / span) * 1000, end = (run.time / span) * 1000
    return { zone: spans(zones, layers.zone).flatMap(([a, b]) => (a <= b ? [[x(a), x(b)]] : [[x(a), end], [0, x(b)]])), secs: [0, x(zones.sectors[0]), x(zones.sectors[1]), end] }
  }, [zones, layers.zone, run, span])
  /** Jump to just before the next or previous slow corner. */
  const hop = (d: 1 | -1) => {
    const to = st.turns.map((q) => Math.max(0, q.a / 10 - 0.6)), t = now.current
    set({ clock: (d > 0 ? to.find((x) => x > t + 0.2) : to.findLast((x) => x < t - 1.2)) ?? (d > 0 ? 0 : to.at(-1) ?? 0) })
  }
  return (
    <div className={'hud' + (full && wide ? ' full' : '')} ref={box}>
      <div className="hwho" style={{ '--team': real?.color ?? '#ff3120' } as React.CSSProperties}>
        {real ? <><strong>{real.name}</strong><span>{real.team}, {real.session.replace(/^Day/, 'testing day')} {real.year}</span></> : <><strong>Simulated lap</strong><span>No car data exists for this track, so this is our 2026 car model</span></>}
        <b className="ht">0:00.000</b>
        <span className="hbest">Lap time {lapTime(run.time)}{real?.tyre && `, ${real.tyre.toLowerCase()} tyres`}</span>
        {st.sectors.length > 0 && <div className="sec">{[1, 2, 3].map((n) => <span key={n}>S{n}<b>–</b></span>)}</div>}
        {rivals && <ol className="rivals" aria-label="Cars on track. Choose one to make it the solid car.">{rivals.map((r, i) => <li key={i}><button aria-pressed={r.solid} onClick={() => lead(i)} style={{ '--team': r.color } as React.CSSProperties} title={`${r.lap.name}, ${r.lap.session} ${r.lap.year}`}><b>{r.lap.code}</b><span>{lapTime(r.lap.time)}</span><em /></button></li>)}</ol>}
      </div>
      <div className="dash">
        <div className="gg" aria-hidden><i /></div>
        <div className="rev"><i /></div>
        <div className="big"><b className="hv">0</b><span>km/h</span></div>
        <div className="big"><b className="hg">1</b><span>gear</span></div>
        <div className="ped"><span><i className="thr" /></span><span><i className="brk" /></span></div>
        <p><span className="gf">0 g</span><span className="aero">Wings closed</span></p>
      </div>
      {full && wide && <LiveData world={world} st={st} ticks={ticks} />}
      <div className="hctl">
        <div className="hrow">
        <div className="tabs" role="group" aria-label="Playback">
          <button onClick={() => { setPlay(!play); set({ pace: play ? 0 : pace }) }}>{play ? 'Pause' : 'Play'}</button>
          {[1, 0.5, 0.2].map((x) => <button key={x} aria-pressed={pace === x} aria-label={`${x} times speed`} onClick={() => { setPace(x); setPlay(true); set({ pace: x }) }}>{x}×</button>)}
          <button onClick={() => hop(-1)} aria-label="Previous corner">← Corner</button><button onClick={() => hop(1)} aria-label="Next corner">Corner →</button>
        </div>
        <div className="tabs" role="group" aria-label="Helicopter angle" title="You can also drag the picture">{VIEWS.map((x, i) => <button key={x.name} aria-pressed={view === i} onClick={() => { setView(i); set({ view: i }) }}>{x.name}</button>)}</div>
        </div>
        <div className="tabs">
          <button aria-pressed={line} onClick={() => { setLine(!line); set({ line: !line }) }}>Racing line</button>
          {zones && <LayerButtons z={zones} l={layers} put={putLayers} />}
          <button aria-pressed={full} onClick={() => setFull(!full)}>Full telemetry</button>
          <button onClick={pick}>{rivals ? 'Change laps' : 'Race the ghosts'}</button>
          <button onClick={leave}>Leave the lap</button>
        </div>
      </div>
      <div className="hbar">
        <svg viewBox="0 0 1000 62" preserveAspectRatio="none" aria-hidden>{bands?.zone.map(([a, b], i) => <rect key={i} x={a} width={b - a} height={62} fill={ZONE} opacity={0.24} />)}{layers.sectors && bands && SECTOR.map((c, i) => <rect key={c} x={bands.secs[i]} width={bands.secs[i + 1] - bands.secs[i]} height={4} fill={c} />)}{speeds.others.map((o, i) => <path key={i} d={o.d} style={{ stroke: o.color, opacity: 0.7 }} />)}<path d={speeds.path} /><path className="b" d={speeds.brake} /></svg><i className="cur" />
        <input ref={bar} type="range" min={0} max={span} step={0.05} defaultValue={0} aria-label="Position in the lap" onChange={(e) => set({ clock: +e.target.value })} onPointerUp={(e) => e.currentTarget.blur()} />
      </div>
      <p className="hnote">{rivals && 'Gaps are to the solid car, at the same place on track. '}{real ? `Speed, gears, throttle and brakes are measured${real.est ? `, except ${Math.round(real.est * 100)}% of the lap where the car sent nothing and they are estimated` : ''}. ` : ''}{world.measured ? 'The road, kerbs, barriers and racing line are measured from a full-size track model. ' : 'Racing line and kerbs are calculated from the track map. '}Line: <i className="p1" /> full throttle <i className="p2" /> part throttle <i className="p3" /> braking</p>
    </div>
  )
}
