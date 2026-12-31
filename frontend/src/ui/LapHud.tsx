'use client'
import { MutableRefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { lapTime } from '../api'
import type { LapWorld } from '../lib/lapWorld'
import { study } from '../lib/study'
import { LiveData } from './LapStudy'

export type Tick = (t: number, x: { v: number; gear: number; thr: number; brk: boolean; rpm: number; long: number; lat: number; straight: boolean }) => void
export type Ticks = Set<Tick>
export type LapControl = { pace?: number; clock?: number; line?: boolean }

/** True on screens wide enough for the live numbers to sit over the picture. */
export function useWide(q = '(min-width: 1100px) and (min-height: 700px)') {
  const [w, set] = useState(false)
  useEffect(() => { const m = matchMedia(q), f = () => set(m.matches); f(); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [q])
  return w
}

/** Dashboard over the lap: written straight to the page, so React does not re-render as the car moves. */
export default function LapHud({ world, ticks, set, leave }: { world: LapWorld; ticks: MutableRefObject<Ticks>; set: (o: LapControl) => void; leave: () => void }) {
  const { run, real } = world, wide = useWide()
  const [pace, setPace] = useState(1), [play, setPlay] = useState(true), [line, setLine] = useState(true), [full, setFull] = useState(true)
  const box = useRef<HTMLDivElement>(null), bar = useRef<HTMLInputElement>(null), now = useRef(0)
  const st = useMemo(() => study(run, world.path, real), [run, world, real])
  useLayoutEffect(() => {
    const q = (s: string) => box.current!.querySelector(s) as HTMLElement
    const el = { v: q('.hv'), g: q('.hg'), t: q('.ht'), thr: q('.thr'), brk: q('.brk'), rpm: q('.rev i'), dot: q('.gg i'), gf: q('.gf'), aero: q('.aero'), cur: q('.cur') }
    const secs = [...box.current!.querySelectorAll<HTMLElement>('.sec b')], ends = st.sectors.map((s) => s.to / 10)
    const say = (e: HTMLElement, s: string) => { if (e.textContent !== s) e.textContent = s }
    let n = 0
    const tick: Tick = (t, x) => {
      now.current = t
      const i = Math.min(run.v.length - 1, Math.round(t * 10)), lat = st.lat[i], long = st.long[i]
      el.thr.style.transform = `scaleY(${x.thr / 100})`; el.brk.style.transform = `scaleY(${x.brk ? 1 : 0})`
      el.rpm.style.transform = `scaleX(${Math.max(0, Math.min(1, (x.rpm - 5000) / 7500))})`
      el.dot.style.transform = `translate(${-Math.max(-5, Math.min(5, lat)) * 6}px, ${Math.max(-5, Math.min(5, long)) * 6}px)`
      el.cur.style.transform = `translateX(${(t / run.time) * 100}%)`; say(el.t, lapTime(t))
      if (n++ % 3) return // text changes about 20 times a second, as fast as anyone can read
      say(el.v, String(Math.round(x.v))); say(el.g, String(x.gear)); say(el.gf, Math.hypot(lat, long).toFixed(1) + ' g'); say(el.aero, x.straight ? 'Wings open' : 'Wings closed')
      if (bar.current && document.activeElement !== bar.current) bar.current.value = String(t)
      ends.forEach((e, k) => say(secs[k], t >= e - 0.05 ? real!.sectors[k]!.toFixed(3) : '–'))
    }
    const all = ticks.current
    all.add(tick)
    return () => { all.delete(tick) }
  }, [run, real, ticks, st])
  const speeds = useMemo(() => {
    const top = Math.max(...run.v), x = (i: number) => ((i / (run.v.length - 1)) * 1000).toFixed(1), y = (v: number) => (56 - (v / top) * 52).toFixed(1)
    let brake = ''
    run.brk.forEach((b, i) => { if (b && !run.brk[i - 1]) brake += `M${x(i)} 60`; if (b) brake += `H${x(Math.min(i + 1, run.v.length - 1))}` })
    return { path: 'M' + run.v.map((v, i) => `${x(i)} ${y(v)}`).join('L'), brake }
  }, [run])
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
        <div className="tabs" role="group" aria-label="Playback">
          <button onClick={() => { setPlay(!play); set({ pace: play ? 0 : pace }) }}>{play ? 'Pause' : 'Play'}</button>
          {[1, 0.5, 0.2].map((x) => <button key={x} aria-pressed={pace === x} aria-label={`${x} times speed`} onClick={() => { setPace(x); setPlay(true); set({ pace: x }) }}>{x}×</button>)}
          <button onClick={() => hop(-1)} aria-label="Previous corner">← Corner</button><button onClick={() => hop(1)} aria-label="Next corner">Corner →</button>
        </div>
        <div className="tabs">
          <button aria-pressed={line} onClick={() => { setLine(!line); set({ line: !line }) }}>Racing line</button>
          <button aria-pressed={full} onClick={() => setFull(!full)}>Full telemetry</button>
          <button onClick={leave}>Leave the lap</button>
        </div>
      </div>
      <div className="hbar">
        <svg viewBox="0 0 1000 62" preserveAspectRatio="none" aria-hidden><path d={speeds.path} /><path className="b" d={speeds.brake} /></svg><i className="cur" />
        <input ref={bar} type="range" min={0} max={run.time} step={0.05} defaultValue={0} aria-label="Position in the lap" onChange={(e) => set({ clock: +e.target.value })} onPointerUp={(e) => e.currentTarget.blur()} />
      </div>
      <p className="hnote">{real ? 'Speed, gears, throttle and brakes are measured. ' : ''}{world.measured ? 'The road, kerbs, barriers and racing line are measured from a full-size track model. ' : 'Racing line and kerbs are calculated from the track map. '}Line: <i className="p1" /> full throttle <i className="p2" /> part throttle <i className="p3" /> braking</p>
    </div>
  )
}
