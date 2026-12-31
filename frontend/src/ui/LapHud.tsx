'use client'
import { MutableRefObject, useEffect, useMemo, useRef, useState } from 'react'
import { lapTime } from '../api'
import type { LapWorld, View } from '../lib/lapWorld'

export type Tick = (t: number, x: { v: number; gear: number; thr: number; brk: boolean; rpm: number; long: number; lat: number; straight: boolean }) => void
const VIEWS: [View, string][] = [['chase', 'Chase'], ['onboard', 'Onboard'], ['heli', 'Helicopter'], ['tv', 'Trackside']]

/** Dashboard over the lap: written straight to the page every frame, so React does not re-render. */
export default function LapHud({ world, tick, set, leave }: {
  world: LapWorld; tick: MutableRefObject<Tick>; set: (o: { pace?: number; view?: View; clock?: number; line?: boolean }) => void; leave: () => void
}) {
  const { run, real } = world
  const [view, setView] = useState<View>('chase'), [pace, setPace] = useState(1), [play, setPlay] = useState(true), [line, setLine] = useState(true)
  const box = useRef<HTMLDivElement>(null), bar = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const q = (s: string) => box.current!.querySelector(s) as HTMLElement
    const el = { v: q('.hv'), g: q('.hg'), t: q('.ht'), thr: q('.thr'), brk: q('.brk'), rpm: q('.rev i'), dot: q('.gg i'), gf: q('.gf'), aero: q('.aero'), cur: q('.cur') }
    const secs = [...box.current!.querySelectorAll<HTMLElement>('.sec b')]
    const ends = real?.sectors.every(Boolean) ? [real.sectors[0]!, real.sectors[0]! + real.sectors[1]!, real.time] : []
    tick.current = (t, x) => {
      el.v.textContent = String(Math.round(x.v)); el.g.textContent = String(x.gear); el.t.textContent = lapTime(t)
      el.thr.style.transform = `scaleY(${x.thr / 100})`; el.brk.style.transform = `scaleY(${x.brk ? 1 : 0})`
      el.rpm.style.transform = `scaleX(${Math.max(0, Math.min(1, (x.rpm - 5000) / 7500))})`
      el.dot.style.transform = `translate(${-Math.max(-5, Math.min(5, x.lat)) * 6}px, ${Math.max(-5, Math.min(5, -x.long)) * -6}px)`
      el.gf.textContent = Math.hypot(x.lat, x.long).toFixed(1) + ' g'
      el.aero.textContent = x.straight ? 'Wings open' : 'Wings closed'
      el.cur.style.left = (t / run.time) * 100 + '%'
      if (bar.current && document.activeElement !== bar.current) bar.current.value = String(t)
      ends.forEach((e, i) => { secs[i].textContent = t >= e - 0.05 ? real!.sectors[i]!.toFixed(3) : '–' })
    }
    return () => { tick.current = () => {} }
  }, [run, real, tick])
  const speeds = useMemo(() => {
    const top = Math.max(...run.v), x = (i: number) => ((i / (run.v.length - 1)) * 1000).toFixed(1), y = (v: number) => (56 - (v / top) * 52).toFixed(1)
    let brake = ''
    run.brk.forEach((b, i) => { if (b && !run.brk[i - 1]) brake += `M${x(i)} 60`; if (b) brake += `H${x(Math.min(i + 1, run.v.length - 1))}` })
    return { path: 'M' + run.v.map((v, i) => `${x(i)} ${y(v)}`).join('L'), brake }
  }, [run])
  return (
    <div className="hud" ref={box}>
      <div className="hwho" style={{ '--team': real?.color ?? '#ff3120' } as React.CSSProperties}>
        {real ? <><strong>{real.name}</strong><span>{real.team}, {real.session.replace(/^Day/, 'testing day')} {real.year}</span></> : <><strong>Simulated lap</strong><span>No car data exists for this track, so this is our 2026 car model</span></>}
        <b className="ht">0:00.000</b>
        <span className="hbest">Lap time {lapTime(run.time)}{real?.tyre && `, ${real.tyre.toLowerCase()} tyres`}</span>
        {real?.sectors.every(Boolean) && <div className="sec">{[1, 2, 3].map((n) => <span key={n}>S{n}<b>–</b></span>)}</div>}
      </div>
      <div className="dash">
        <div className="gg" aria-hidden><i /></div>
        <div className="rev"><i /></div>
        <div className="big"><b className="hv">0</b><span>km/h</span></div>
        <div className="big"><b className="hg">1</b><span>gear</span></div>
        <div className="ped"><span><i className="thr" /></span><span><i className="brk" /></span></div>
        <p><span className="gf">0 g</span><span className="aero">Wings closed</span></p>
      </div>
      <div className="hctl">
        <div className="tabs" role="group" aria-label="Camera">{VIEWS.map(([k, n]) => <button key={k} aria-pressed={view === k} onClick={() => { setView(k); set({ view: k }) }}>{n}</button>)}</div>
        <div className="tabs" role="group" aria-label="Playback">
          <button onClick={() => { setPlay(!play); set({ pace: play ? 0 : pace }) }}>{play ? 'Pause' : 'Play'}</button>
          {[1, 0.5, 0.2].map((x) => <button key={x} aria-pressed={pace === x} onClick={() => { setPace(x); setPlay(true); set({ pace: x }) }}>{x}×</button>)}
          <button aria-pressed={line} onClick={() => { setLine(!line); set({ line: !line }) }}>Racing line</button>
          <button onClick={leave}>From above</button>
        </div>
      </div>
      <div className="hbar">
        <svg viewBox="0 0 1000 62" preserveAspectRatio="none" aria-hidden><path d={speeds.path} /><path className="b" d={speeds.brake} /></svg><i className="cur" />
        <input ref={bar} type="range" min={0} max={run.time} step={0.05} defaultValue={0} aria-label="Position in the lap" onChange={(e) => set({ clock: +e.target.value })} onPointerUp={(e) => e.currentTarget.blur()} />
      </div>
      <p className="hnote">{real ? 'Speed, gears, throttle and brakes are measured. ' : ''}{world.exact ? 'The track, racing line and TV cameras come from your own track model. ' : world.measured ? 'So are the road, kerbs and stands. The racing line is calculated. ' : 'Racing line and kerbs are calculated from the track map. '}Line colours: <i className="p1" /> full throttle <i className="p2" /> part throttle <i className="p3" /> braking</p>
    </div>
  )
}
