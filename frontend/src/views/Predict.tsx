'use client'
import { Fragment, useState } from 'react'
import { Link } from '../ui/Link'
import { day, pct, Pick, Prediction, useApi } from '../api'
import { usePro } from '../ui/pro'
import { Bar, favourite, Img, Initials, PageHead, Status } from '../ui/bits'

type Score = { winner: number; winner_in_top3: number; podium: number; log_loss: number }
type Year = { year: number; races: number; before_quali: Score; after_quali: Score; baseline: { pole: number; points_leader: number } }

/** Last five finishes, newest on the right, and whether points per race are rising. */
function Form({ d }: { d: Pick }) {
  const t = d.trend ?? 0
  return (
    <span className="form">
      {d.recent.map((r, i) => <i key={i} className={r == null ? 'dnf' : r <= 3 ? 'pod' : r <= 10 ? 'pts' : ''} title={r ? 'Finished P' + r : 'Did not finish'}>{r ?? 'R'}</i>)}
      {!d.recent.length && 'New'}
      {Math.abs(t) >= 1.5 && <em className={t > 0 ? 'gain' : 'loss'} title={`${Math.abs(t)} points a race ${t > 0 ? 'more' : 'fewer'} in the last three races than in the five before`}>{t > 0 ? '▲' : '▼'}<span className="sr">{t > 0 ? 'improving' : 'dropping'}</span></em>}
    </span>
  )
}

function Why({ d, scale }: { d: Pick; scale: number }) {
  const peak = Math.max(...d.dist)
  return (
    <div className="why">
      <div>
        <h3>What moves {d.last} up or down</h3>
        <ul className="factors">
          {[...d.factors].sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, 6).map((f) => (
            <li key={f.key}>
              <span>{f.label}</span>
              <span className="axis"><i className={f.value >= 0 ? 'up' : 'down'} style={{ width: `${(Math.abs(f.value) / scale) * 50}%` }} /></span>
              <b>{f.value >= 0 ? '+' : '−'}{Math.abs(f.value).toFixed(2)}</b>
            </li>
          ))}
        </ul>
        <p className="note">Compared with the average driver on this grid.</p>
      </div>
      <div>
        <h3>Chance of each finishing position</h3>
        <div className="dist">
          {d.dist.map((v, i) => (
            <span key={i} tabIndex={0} data-tip={`P${i + 1}: ${pct(v)}`}><i style={{ height: `${(v / peak) * 100}%`, background: d.team.color }} /><em>{i % 3 === 0 ? i + 1 : ''}</em></span>
          ))}
        </div>
        <p className="note">Win chance {pct(d.dryWin)} if it stays dry, {pct(d.wetWin)} if it rains.</p>
      </div>
    </div>
  )
}

type Model = { factors: { key: string; label: string; before: number | null; after: number | null }[] }
/** Hardcore mode: what the model learned to care about. */
function Weights() {
  const { data } = useApi<Model>('/model')
  if (!data) return null
  const max = Math.max(...data.factors.flatMap((f) => [Math.abs(f.before ?? 0), Math.abs(f.after ?? 0)]))
  const cell = (v: number | null) => <td>{v == null ? 'Not used' : <><Bar v={Math.abs(v)} max={max} />{v < 0 ? '−' : ''}{Math.abs(v).toFixed(2)}</>}</td>
  return (
    <section className="wrap band">
      <h2>Inside the model</h2>
      <div className="scroll"><table className="ptable figs"><thead><tr><th>Factor</th><th>Weight before qualifying</th><th>Weight after qualifying</th></tr></thead>
        <tbody>{[...data.factors].sort((a, b) => Math.abs(b.after ?? b.before ?? 0) - Math.abs(a.after ?? a.before ?? 0)).map((f) => <tr key={f.key}><th scope="row">{f.label}</th>{cell(f.before)}{cell(f.after)}</tr>)}</tbody></table></div>
      <p className="note">A Plackett-Luce model: it learns weights that make the finishing orders of past races most likely. Factors overlap, so a small or negative weight can mean another factor already covers it.</p>
    </section>
  )
}

export default function Predict() {
  const { pro } = usePro()
  const { data, error } = useApi<Prediction>('/prediction', 300000)
  const acc = useApi<Year[]>('/accuracy')
  const [open, setOpen] = useState<string | null>(null)
  if (!data) return <><PageHead title="Prediction" /><div className="wrap"><Status error={error} what="the prediction" /></div></>
  const ds = favourite(data.drivers)
  const scale = Math.max(...ds.flatMap((d) => d.factors.map((f) => Math.abs(f.value))))
  const y = acc.data?.at(-1)
  return (
    <>
      <PageHead title={data.race.name}>
        <p>{day(data.race.start, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}. {data.stage === 'after-qualifying'
          ? 'Updated with the qualifying result.' : 'This is the early prediction. It updates once qualifying sets the grid.'}
          {data.opener && ' It is the first race of a new season, so form comes from last year and new cars could change the order.'}</p>
      </PageHead>

      <section className="wrap raincard">
        <div className="drops" style={{ '--wet': data.rain.chance } as React.CSSProperties} aria-hidden>{Array.from({ length: 18 }, (_, i) => <i key={i} style={{ '--k': i } as React.CSSProperties} />)}</div>
        <strong>{pct(data.rain.chance)}</strong>
        <p><b>Chance of rain in the race</b>{data.rain.source === 'forecast' ? 'From the current forecast.' : data.rain.source === 'history' ? 'How often it rained around this date in the past nine years. The forecast takes over 15 days before the race.' : 'A typical figure, as no local record is available.'} The model runs wet and dry races separately and mixes them by this chance.</p>
      </section>

      <section className="podium wrap" aria-label="Predicted podium">
        {[ds[1], ds[0], ds[2]].map((d, i) => (
          <Link key={d.id} href={`/drivers/${d.id}`} className={'step s' + [2, 1, 3][i]} style={{ '--team': d.team.color } as React.CSSProperties}>
            <Img src={d.cutout ?? d.photo?.src} alt="" fallback={<Initials d={d} />} eager />
            <div><b>{[2, 1, 3][i]}</b><span>{d.name}<small>{pct(d.win)} to win</small></span></div>
          </Link>
        ))}
      </section>

      <section className="wrap band">
        <h2>All {ds.length} drivers</h2>
        <div className="scroll">
          <table className="ptable">
            <thead><tr><th>Driver</th><th>Team</th><th>Last five</th><th>Win</th><th>Podium</th><th>Points</th><th>Average finish</th><th><span className="sr">Details</span></th></tr></thead>
            <tbody>
              {ds.map((d) => (
                <Fragment key={d.id}>
                  <tr>
                    <th scope="row"><i className="chip" style={{ background: d.team.color }} />{d.name}</th>
                    <td>{d.team.name}</td>
                    <td><Form d={d} /></td>
                    <td><Bar v={d.win} max={ds[0].win} color={d.team.color} />{pct(d.win)}</td>
                    <td>{pct(d.podium)}</td><td>{pct(d.points)}</td><td>{d.expected.toFixed(1)}</td>
                    <td><button className="mini" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>{open === d.id ? 'Hide' : 'Why?'}<span className="sr"> {d.name}</span></button></td>
                  </tr>
                  {open === d.id && <tr className="whyrow"><td colSpan={8}><Why d={d} scale={scale} /></td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {pro && <Weights />}
      <section className="chalk">
        <div className="wrap">
          <h2>How often it is right</h2>
          <p className="wide">Each season below was predicted by a model that had only seen earlier seasons.
            {y && ` In ${y.year} it named the winner in ${pct(y.before_quali.winner)} of races before qualifying and ${pct(y.after_quali.winner)} after. The pole-sitter won ${pct(y.baseline.pole)}.`}</p>
          {acc.data ? <div className="scroll"><table className="ptable">
            <thead>
              <tr><td /><th colSpan={2}>Before qualifying</th><th colSpan={2}>After qualifying</th><th colSpan={2}>Simple guesses</th></tr>
              <tr><th>Season</th><th>Winner</th><th>Winner in top 3</th><th>Winner</th><th>Winner in top 3</th><th>Pole wins</th><th>Points leader wins</th></tr>
            </thead>
            <tbody>{[...acc.data].reverse().map((r) => (
              <tr key={r.year}><th scope="row">{r.year}</th><td>{pct(r.before_quali.winner)}</td><td>{pct(r.before_quali.winner_in_top3)}</td>
                <td>{pct(r.after_quali.winner)}</td><td>{pct(r.after_quali.winner_in_top3)}</td><td>{pct(r.baseline.pole)}</td><td>{pct(r.baseline.points_leader)}</td></tr>
            ))}</tbody>
          </table></div> : <Status error={acc.error} what="the scorecard" />}
          <p className="note">Trained on {data.trainedOn} races, up to {day(data.upTo, { day: 'numeric', month: 'long', year: 'numeric' })}. Rain effects come from {data.wetRaces} wet races, so treat them as rough. It does not know about upgrades or grid penalties announced after qualifying. For interest only, not betting advice.</p>
        </div>
      </section>
    </>
  )
}
