'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { get, lapTime, useApi } from '../api'
import type { Picked } from '../lib/fit'
import { Lap, Session, TelDriver, Trace, TYRE } from '../lib/tel'
import Select from './Select'

type Held = { key: number; name: string; year: number; date: string; race: boolean }
type Slot = { id: number; key: number; number: number; lap: number }

/** Laps that can be raced: timed, flying, and not behind a safety car or through the pits. */
const good = (s: Session, d: TelDriver) => {
  const all = d.laps.filter((l) => l.t && l.at != null && !l.out && !l.del && !(s.race && l.n === 1)), top = Math.min(...all.map((l) => l.t!))
  return all.filter((l) => l.t! < top * 1.25)
}
const best = (s: Session, d: TelDriver) => good(s, d).reduce<Lap | null>((m, l) => (!m || l.t! < m.t! ? l : m), null)
const field = (s: Session) => s.drivers.map((d) => ({ d, l: best(s, d) })).filter((x): x is { d: TelDriver; l: Lap } => !!x.l).sort((a, b) => a.l.t! - b.l.t!)

/** Choose two to four laps from any qualifying or race held here, and which of them is the solid car. */
export default function GhostPicker({ id, label, busy, error, onClose, onGo }: { id: string; label: string; busy: boolean; error: string; onClose: () => void; onGo: (laps: Picked[], main: number) => void }) {
  const box = useRef<HTMLDialogElement>(null), count = useRef(0)
  const held = useApi<Held[]>(`/telemetry/circuit/${id}`)
  const [data, setData] = useState<Record<number, Session>>({}), [slots, setSlots] = useState<Slot[]>([]), [main, setMain] = useState(0)
  const [wait, setWait] = useState(false), [err, setErr] = useState('')
  useEffect(() => { if (!box.current?.open) box.current?.showModal() }, [])

  const load = async (key: number) => {
    if (data[key]) return data[key]
    setWait(true)
    try { const s = await get<Session>(`/telemetry/session/${key}`); setData((m) => ({ ...m, [key]: s })); return s } finally { setWait(false) }
  }
  const slot = (key: number, number: number, lap: number): Slot => ({ id: ++count.current, key, number, lap })
  /** The quickest driver of a session who is not on the list yet. */
  const fill = (s: Session, used: Slot[], n = 1) => field(s).filter(({ d }) => !used.some((u) => u.key === s.key && u.number === d.number)).slice(0, n).map(({ d, l }) => slot(s.key, d.number, l.n))
  useEffect(() => {
    if (!held.data?.length || slots.length) return
    const first = held.data.find((s) => !s.race) ?? held.data[0]
    load(first.key).then((s) => setSlots(fill(s, [], 2)), (e: Error) => setErr(e.message))
  }, [held.data]) // eslint-disable-line react-hooks/exhaustive-deps

  const put = (i: number, x: Slot) => { setErr(''); setSlots((a) => a.map((q, j) => (j === i ? { ...x, id: q.id } : q))) }
  const session = async (i: number, key: number) => {
    setErr('')
    try {
      const s = await load(key), same = s.drivers.find((d) => d.number === slots[i].number && data[slots[i].key]?.drivers.some((q) => q.number === d.number && q.code === d.code)), l = same && best(s, same)
      const next = same && l ? slot(key, same.number, l.n) : fill(s, slots)[0]
      if (next) put(i, next); else setErr('That session has no complete laps.')
    } catch (e) { setErr((e as Error).message) }
  }
  const drop = (i: number) => { setSlots((a) => a.filter((_, j) => j !== i)); setMain((m) => (m === i ? 0 : m > i ? m - 1 : m)) }
  const twice = new Set(slots.map((s) => `${s.key}-${s.number}-${s.lap}`)).size < slots.length
  const go = async () => {
    setErr(''); setWait(true)
    try {
      const laps = await Promise.all(slots.map(async (s): Promise<Picked> => {
        const w = data[s.key], driver = w.drivers.find((d) => d.number === s.number)!
        return { session: w, driver, lap: driver.laps.find((l) => l.n === s.lap)!, trace: await get<Trace>(`/telemetry/lap/${s.key}/${s.number}/${s.lap}`).catch((e: Error) => { throw new Error(`${driver.name}, lap ${s.lap}: ${e.message}`) }) }
      }))
      onGo(laps, main)
    } catch (e) { setErr((e as Error).message) }
    setWait(false)
  }
  const sessions = useMemo(() => (held.data ?? []).map((s) => ({ value: s.key, label: `${s.year} ${s.name}` })), [held.data])
  const say = err || error || held.error
  return (
    <dialog ref={box} className="ghostbox" aria-labelledby="ghost-title" onClose={onClose} onClick={(e) => { if (e.target === box.current) box.current?.close() }} data-lenis-prevent>
      <div>
        <h2 id="ghost-title">Race the ghosts</h2>
        <p>Pick two to four laps of {label}. They all start together: one solid car, the others as ghosts.</p>
        {held.data && !held.data.length ? <p className="ghostsay">There are no recorded laps here. Lap data begins in 2023, so only tracks raced since then can be compared.</p> : <>
          <ol>{slots.map((s, i) => {
            const w = data[s.key], d = w?.drivers.find((x) => x.number === s.number)
            return w && d && <li key={s.id} style={{ '--team': d.color } as React.CSSProperties}>
              <button type="button" className="solid" role="radio" aria-checked={main === i} onClick={() => setMain(i)} aria-label={`${d.name}: ${main === i ? 'solid car' : 'ghost car'}. Make this the solid car.`}><i aria-hidden /><span>{main === i ? 'Solid' : 'Ghost'}</span></button>
              <Select label="Session" hideLabel value={s.key} options={sessions} onChange={(k) => session(i, k)} />
              <Select label="Driver" hideLabel value={s.number} options={field(w).map(({ d: x, l }) => ({ value: x.number, label: x.name, hint: lapTime(l.t), mark: <i className="chip" style={{ background: x.color }} /> }))} onChange={(n) => { const q = w.drivers.find((x) => x.number === n)!; put(i, slot(s.key, n, best(w, q)!.n)) }} />
              <Select label="Lap" hideLabel value={s.lap} options={[...good(w, d)].sort((a, b) => a.t! - b.t!).map((l, k) => ({ value: l.n, label: `Lap ${l.n}, ${lapTime(l.t)}`, hint: k ? l.tyre?.toLowerCase() : 'best', mark: l.tyre && <i className="chip" style={{ background: TYRE[l.tyre] }} /> }))} onChange={(n) => put(i, { ...s, lap: n })} />
              <button type="button" className="mini" disabled={slots.length < 3} onClick={() => drop(i)} aria-label={`Remove ${d.name}`}>Remove</button>
            </li>
          })}</ol>
          <p className="ghostsay" role={say || twice ? 'alert' : 'status'}>{say || (twice ? 'The same lap is on the list twice. Change one of them.' : wait || !held.data ? 'Fetching lap data. A session nobody has opened before takes a few seconds.' : '')}</p>
          <div className="controls">
            <button type="button" className="mini" disabled={wait || slots.length < 2 || slots.length > 3} onClick={() => setSlots((a) => [...a, ...fill(data[a[a.length - 1].key], a)])}>{slots.length > 3 ? 'Four is the most' : 'Add a car'}</button>
            <button type="button" className="slant" disabled={wait || busy || twice || slots.length < 2} onClick={go}>{busy ? 'Building the track…' : wait ? 'Loading…' : 'Start the lap'}</button>
          </div></>}
        <button type="button" className="mini shut" onClick={() => box.current?.close()}>Close</button>
      </div>
    </dialog>
  )
}
