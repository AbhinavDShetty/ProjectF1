'use client'
import { useEffect, useMemo, useState } from 'react'
import { useApi, useLast } from '../api'
import { PageHead, Status } from '../ui/bits'
import Select from '../ui/Select'

type D = { name: string; last: string; code: string; color: string }
type RaceRes = { round: number; name: string; done: boolean; mult: number; order: string[]; extra: Record<string, number> }
type Data = { year: number; last: number; own: string; scoring: { id: string; label: string; points: number[] }[]; races: RaceRes[]; drivers: Record<string, D> }

const num = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1))

/** Points, then wins, then best results, as in the real rules. */
function table(races: RaceRes[], pts: number[], extras: boolean, ids: string[]) {
  const t = new Map(ids.map((d) => [d, { id: d, pts: 0, places: [] as number[] }]))
  for (const r of races) {
    r.order.forEach((d, i) => { const x = t.get(d); if (x) { x.pts += (pts[i] ?? 0) * (extras ? r.mult : 1); x.places[i] = (x.places[i] ?? 0) + 1 } })
    if (extras) for (const [d, v] of Object.entries(r.extra)) { const x = t.get(d); if (x) x.pts += v }
  }
  return [...t.values()].sort((a, b) => {
    if (a.pts !== b.pts) return b.pts - a.pts
    for (let i = 0; i < 24; i++) { const d = (b.places[i] ?? 0) - (a.places[i] ?? 0); if (d) return d }
    return 0
  })
}

export function WhatIf() {
  const [year, setYear] = useState(2021)
  const got = useApi<Data>(`/whatif/${year}`), error = got.error
  const data = useLast(got.data)
  const [sys, setSys] = useState<string | null>(null)
  const [edits, setEdits] = useState<Record<number, string[]>>({})
  const [size, setSize] = useState(5)
  useEffect(() => { setEdits({}); setSys(null) }, [data?.year])

  const ids = useMemo(() => Object.keys(data?.drivers ?? {}), [data])
  const own = data?.scoring.find((s) => s.id === data.own)
  const use = data?.scoring.find((s) => s.id === (sys ?? data.own))
  const races = useMemo(() => (data?.races ?? []).map((r) => ({ ...r, order: edits[r.round] ?? r.order })), [data, edits])
  if (!data || !own || !use) return <><PageHead title="What if" /><div className="wrap"><Status error={error} what="the season" /></div></>

  const was = table(data.races, own.points, true, ids)
  const now = table(races, use.points, use.id === data.own, ids)
  const place = new Map(was.map((r, i) => [r.id, i]))
  const cols = [...new Set([...was.slice(0, size), ...now.slice(0, size)].map((r) => r.id))].slice(0, size + 3)
  const changed = Object.keys(edits).length > 0 || use.id !== data.own
  const started = data.races.some((r) => r.done)
  const champ = data.drivers[now[0].id], real = data.drivers[was[0].id]
  const over = data.races.every((r) => r.done)

  // Move a driver to a place; whoever was there takes the old one. '' means no finish.
  const move = (r: RaceRes, d: string, to: string) => {
    const o = [...(edits[r.round] ?? r.order)]
    const from = o.indexOf(d), k = to === '' ? -1 : +to - 1
    if (k < 0) { if (from >= 0) o.splice(from, 1) }
    else if (from >= 0 && k < o.length) { [o[from], o[k]] = [o[k], o[from]] }
    else { if (from >= 0) o.splice(from, 1); while (o.length < k) o.push(''); if (o[k] === '') o[k] = d; else o.splice(k, 0, d) }
    while (o.at(-1) === '') o.pop()
    setEdits((e) => { const n = { ...e, [r.round]: o }; if (o.join() === r.order.join()) delete n[r.round]; return n })
  }
  const gap = now[0].pts - now[1].pts, by = gap ? `by ${num(gap)} points` : 'level on points, with the better results'
  return (
    <>
      <PageHead title="What if">
        <p>Rewrite a season and see who takes the title. Change any finishing position, or score the whole year under different rules.</p>
        <div className="controls">
          <Select label="Season" value={year} onChange={setYear} options={Array.from({ length: data.last - 1990 }, (_, i) => data.last - i).map((y) => ({ value: y, label: String(y) }))} />
          <Select label="Points" value={use.id} onChange={(v) => setSys(v)} options={data.scoring.map((s) => ({ value: s.id, label: s.label, hint: s.id === data.own ? 'Used that year' : undefined }))} />
          {changed && <button className="slant" onClick={() => { setEdits({}); setSys(null) }}>Reset</button>}
        </div>
      </PageHead>
      <div className="wrap">
        <p className="verdict" aria-live="polite" key={now[0].id + changed}>
          {!started && !changed ? <>The {year} season has not started. Enter results below to play it out.</>
            : changed && now[0].id !== was[0].id && started ? <><b>{champ.name}</b> {over ? 'is champion' : 'leads'} instead of {real.name}, {by}.</>
              : <><b>{champ.name}</b> {changed && started ? 'still ' : ''}{over ? 'wins the title' : 'leads'} {by}.</>}
        </p>
        <div className="whatif">
          <ol className="wtable" aria-label="Championship">
            {now.slice(0, 10).map((r, i) => {
              const d = data.drivers[r.id], shift = place.get(r.id)! - i
              return (
                <li key={r.id} style={{ '--row': i, '--team': d.color } as React.CSSProperties}>
                  <b>{i + 1}</b><i className="chip" style={{ background: d.color }} /><span>{d.last}</span>
                  {changed && shift !== 0 ? <small className={shift > 0 ? 'gain' : 'loss'}>{shift > 0 ? '▲' : '▼'} {Math.abs(shift)}<span className="sr"> places</span></small> : <small />}
                  <strong>{num(r.pts)}</strong>
                </li>
              )
            })}
          </ol>
          <div>
            <div className="scroll" data-lenis-prevent-touch>
              <table className="ptable wgrid">
                <thead><tr><th>Race</th>{cols.map((d) => <th key={d}><i className="chip" style={{ background: data.drivers[d].color }} /><abbr title={data.drivers[d].name}>{data.drivers[d].code}</abbr></th>)}</tr></thead>
                <tbody>{races.map((r, n) => (
                  <tr key={r.round} className={edits[r.round] ? 'edited' : ''}>
                    <th scope="row">{r.name}</th>
                    {cols.map((d) => {
                      const p = r.order.indexOf(d) + 1, orig = data.races[n].order.indexOf(d) + 1
                      return <td key={d}><Cell key={year + '-' + p} value={p} changed={p !== orig} label={`${data.drivers[d].name}, ${r.name} finish`} onSet={(v) => move(data.races[n], d, v)} /></td>
                    })}
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <div className="controls">
              {size < Math.min(20, ids.length) && <button className="mini" onClick={() => setSize(size + 5)}>Show more drivers</button>}
              <p className="note">Type a position, or clear it for a retirement. Whoever held that place swaps. {use.id === data.own ? 'Sprint and fastest-lap points stay as they were.' : 'Sprint and fastest-lap points are left out under other rules.'}</p>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

function Cell({ value, changed, label, onSet }: { value: number; changed: boolean; label: string; onSet: (v: string) => void }) {
  const [v, setV] = useState(value ? String(value) : '')
  const done = () => {
    if (v === (value ? String(value) : '')) return
    if (v === '' || (+v >= 1 && +v <= 24)) onSet(v); else setV(value ? String(value) : '')
  }
  return <input className={changed ? 'moved' : ''} inputMode="numeric" aria-label={label} value={v} placeholder="–" onFocus={(e) => e.target.select()}
    onChange={(e) => setV(e.target.value.replace(/\D/g, '').slice(0, 2))} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') done() }} />
}
