'use client'
import { useMemo, useState } from 'react'
import { useParams } from 'next/navigation'
import { Link } from '../ui/Link'
import { day, Driver, ordinal, useApi } from '../api'
import Select from '../ui/Select'
import { Count, Credit, DriverCard, Letters, Flag, Img, Initials, PageHead, Status, useTitle } from '../ui/bits'

const PAGE = 48

/** Current drivers belong to one team. Everyone else counts for every team they raced for. */
const teamsOf = (d: Driver, now: boolean) => (now ? (d.team ? [d.team.name] : []) : d.teams)

/** Drivers we have no photo of stay out of the browsing lists. Searching finds them like anyone else. */
const seen = (d: Driver) => !!(d.photo || d.cutout)

export function Drivers() {
  const { data, error } = useApi<Driver[]>('/drivers')
  const [tab, setTab] = useState<'current' | 'champions' | 'winners' | 'past'>('current')
  const [decade, setDecade] = useState(0)
  const [q, setQ] = useState('')
  const [team, setTeam] = useState(''), [land, setLand] = useState('')
  const [sort, setSort] = useState<'best' | 'name' | 'starts' | 'young' | 'recent'>('best')
  const [n, setN] = useState(PAGE)
  const list = useMemo(() => {
    const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    const s = plain(q.trim())
    return (data ?? []).filter((d) => {
      if (team && !teamsOf(d, tab === 'current' && !s).includes(team)) return false
      if (land && d.nationality !== land) return false
      if (s) return plain([d.name, d.country, d.nationality, ...d.teams].join(' ')).includes(s)
      if (!seen(d)) return false
      if (tab === 'current') return d.current
      if (tab === 'champions' && !d.titles) return false
      if (tab === 'winners' && !d.wins) return false
      if (tab === 'past' && d.current) return false
      return !decade || (d.from < decade + 10 && d.to >= decade)
    }).sort((a, b) => sort === 'name' ? a.last.localeCompare(b.last) : sort === 'starts' ? b.starts - a.starts : sort === 'young' ? b.born.localeCompare(a.born) : sort === 'recent' ? b.to - a.to || b.starts - a.starts
      : tab === 'current' && !s ? (a.team?.name ?? '').localeCompare(b.team?.name ?? '')
      : b.titles - a.titles || b.wins - a.wins || b.podiums - a.podiums || b.starts - a.starts)
  }, [data, tab, q, decade, team, land, sort])
  const pool = (data ?? []).filter((d) => (q ? true : seen(d)) && (tab === 'current' ? d.current : tab === 'champions' ? d.titles > 0 : tab === 'winners' ? d.wins > 0 : !d.current))
  const tally = (f: (d: Driver) => string[]) => {
    const m = new Map<string, number>()
    pool.forEach((d) => { for (const k of f(d)) m.set(k, (m.get(k) ?? 0) + 1) })
    return [{ value: '', label: 'Any' }, ...[...m].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => ({ value: k, label: k, hint: String(v) }))]
  }
  const filtered = !!(team || land || decade || q || sort !== 'best')
  const clear = () => { setTeam(''); setLand(''); setDecade(0); setQ(''); setSort('best'); setN(PAGE) }
  const go = (t: typeof tab) => { setTab(t); setQ(''); setTeam(''); setLand(''); setDecade(0); setN(PAGE) }
  const count = (f: (d: Driver) => boolean) => data?.filter((d) => seen(d) && f(d)).length ?? 0
  return (
    <>
      <PageHead title="Drivers">
        <p>Everyone who has started a World Championship race, from 1950 to today.</p>
        <div className="controls">
          <div className="tabs" role="group" aria-label="Which drivers">
            <button aria-pressed={!q && tab === 'current'} onClick={() => go('current')}>Current ({count((d) => d.current)})</button>
            <button aria-pressed={!q && tab === 'champions'} onClick={() => go('champions')}>Champions ({count((d) => d.titles > 0)})</button>
            <button aria-pressed={!q && tab === 'winners'} onClick={() => go('winners')}>Race winners ({count((d) => d.wins > 0)})</button>
            <button aria-pressed={!q && tab === 'past'} onClick={() => go('past')}>All past ({count((d) => !d.current)})</button>
          </div>
          <Select label="Team" value={team} onChange={(v) => { setTeam(v); setN(PAGE) }} options={tally((d) => teamsOf(d, tab === 'current'))} />
          <Select label="Nationality" value={land} onChange={(v) => { setLand(v); setN(PAGE) }} options={tally((d) => [d.nationality])} />
          {tab !== 'current' && <Select label="Era" value={decade} onChange={(v) => { setDecade(v); setN(PAGE) }} options={[{ value: 0, label: 'Any' }, ...[1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020].map((d) => ({ value: d, label: `${d}s` }))]} />}
          <Select label="Sort by" value={sort} onChange={(v) => { setSort(v); setN(PAGE) }} options={[{ value: 'best', label: tab === 'current' ? 'Team' : 'Most successful' }, { value: 'name', label: 'Surname' }, { value: 'starts', label: 'Most starts' }, { value: 'young', label: 'Youngest' }, { value: 'recent', label: 'Latest to race' }]} />
          <label>Search <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setN(PAGE) }} placeholder="Senna, Finland, Lotus…" /></label>
        </div>
        {data && <p className="tally" role="status">{list.length} {list.length === 1 ? 'driver' : 'drivers'}{filtered && <button className="mini" onClick={clear}>Clear filters</button>}{!q && tab !== 'current' && <span>Search also finds {data.filter((d) => !seen(d)).length} drivers without a photo.</span>}</p>}
      </PageHead>
      <div className="wrap">
        {!data ? <Status error={error} what="drivers" /> : !list.length ? <p className="status">No driver matches those filters.{!q && ' Drivers without a photo only show up in search.'}</p> : <>
          <div className="dgrid">{list.slice(0, n).map((d) => <DriverCard key={d.id} d={d} />)}</div>
          {list.length > n && <button className="slant wide-btn" onClick={() => setN(n + PAGE)}>Show more ({list.length - n} left)</button>}
        </>}
      </div>
    </>
  )
}

type Detail = Driver & {
  seasons: { year: number; pos: string | null; starts: number; wins: number; podiums: number; poles: number; points: number; team: string | null }[]
  recent: { year: number; round: number; gp: string; circuit: string; pos: string; grid: string | null; points: number | null; reason: string | null }[]
}

export function DriverPage() {
  const { id } = useParams()
  const { data: d, error } = useApi<Detail>(`/drivers/${id}`)
  useTitle(d?.name ?? 'Driver')
  if (!d) return <div className="pagehead"><Status error={error} what="this driver" /></div>
  const stats: [string, number][] = [['Titles', d.titles], ['Wins', d.wins], ['Podiums', d.podiums], ['Poles', d.poles], ['Fastest laps', d.fastest], ['Starts', d.starts]]
  return (
    <>
      <section className={'dhero' + (d.cutout ? ' cut' : '')} style={{ '--team': d.team?.color } as React.CSSProperties}>
        <div className="dt">
          <h1><small>{d.first}</small><Letters text={d.last} /></h1>
          <p><Flag cc={d.cc} name={d.country} /> {d.current ? `${d.team?.name}${d.number ? `, number ${d.number}` : ''}` : `${d.team?.name ?? ''}, ${d.from === d.to ? d.from : `${d.from}–${d.to}`}`}</p>
          <p>Born {day(d.born, { day: 'numeric', month: 'long', year: 'numeric' })} in {d.birthplace}{d.died && `. Died ${day(d.died, { day: 'numeric', month: 'long', year: 'numeric' })}`}</p>
          <Link className="slant" href={`/compare?a=${d.id}`}>Compare with another driver</Link>
        </div>
        <figure><Img src={d.cutout ?? d.photo?.src} alt={d.name} fallback={<Initials d={d} />} eager />{!d.cutout && d.photo && <figcaption><Credit p={d.photo} /></figcaption>}</figure>
      </section>
      <div className="kerb" aria-hidden />
      <section className="chalk"><dl className="wrap statline">{stats.map(([k, v]) => <div key={k}><dt>{k}</dt><dd><Count to={v} /></dd></div>)}</dl></section>
      <div className="wrap band">
        {d.current && d.team?.car && <Img className="car" src={d.team.car} alt={`${d.team.name} 2026 car`} fallback={null} />}
        {d.recent.length > 0 && <><h2>{d.current ? 'Recent races' : 'Last races'}</h2>
          <ul className="recent">{d.recent.map((r) => (
            <li key={r.year + '-' + r.round}><b>{/^\d+$/.test(r.pos) ? ordinal(+r.pos) : r.pos}</b><Link href={`/tracks/${r.circuit}`}>{r.gp} {r.year}</Link><small>{r.reason ?? (r.grid ? `Started ${/^\d+$/.test(r.grid) ? ordinal(+r.grid) : r.grid}` : '')}</small></li>
          ))}</ul></>}
        {d.seasons.length > 0 && <><h2>Season by season</h2>
          <div className="scroll"><table className="ptable">
            <thead><tr><th>Year</th><th>Team</th><th>Championship</th><th>Starts</th><th>Wins</th><th>Podiums</th><th>Poles</th><th>Points</th></tr></thead>
            <tbody>{d.seasons.map((s) => <tr key={s.year} className={s.pos === '1' ? 'champ' : ''}><th scope="row">{s.year}</th><td>{s.team?.replaceAll(',', ', ')}</td><td>{s.pos && /^\d+$/.test(s.pos) ? ordinal(+s.pos) : s.pos ?? '–'}</td><td>{s.starts}</td><td>{s.wins}</td><td>{s.podiums}</td><td>{s.poles}</td><td>{s.points}</td></tr>)}</tbody>
          </table></div></>}
      </div>
    </>
  )
}
