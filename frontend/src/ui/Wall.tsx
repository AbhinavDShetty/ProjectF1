'use client'
import { useState } from 'react'
import { Pick, Race } from '../api'
import { Link } from './Link'
import Trace from './Trace'

const css = (o: Record<string, string | number>) => o as React.CSSProperties
/** A car picture to fall back on when a team has a new driver. */
const PAINT: Record<string, string> = { alpine: 'GAS', 'aston-martin': 'ALO', audi: 'HUL', cadillac: 'PER', ferrari: 'LEC', haas: 'BEA', mclaren: 'NOR', mercedes: 'ANT', 'racing-bulls': 'LAW', 'red-bull': 'VER', williams: 'ALB' }

/** What the site can do, as a pit wall: pick a channel on the left, see it on the big screen. */
export default function Wall({ race, top }: { race: Race; top: Pick[] }) {
  const [at, setAt] = useState(0), track = `/tracks/${race.circuit.id}`
  const items: { href: string; name: string; what: string; go: string; view: React.ReactNode }[] = [
    { href: track + '#fly', name: 'Fly a lap', what: `Follow a real lap of ${race.short} from the helicopter, with speed, gears and pedals from the car.`, go: 'Fly a lap', view: <img src="/world/chase.webp" alt="" width={2000} height={1188} loading="lazy" decoding="async" /> },
    { href: track + '#ghosts', name: 'Race the ghosts', what: 'Put two to four real laps on track together. One car is solid, the others are ghosts.', go: 'Pick the laps', view: <div className="w-ghost"><span className="road" aria-hidden /><span className="rub" aria-hidden />{top.filter((d, i) => top.findIndex((x) => x.team.id === d.team.id) === i).slice(0, 3).map((d, k) => <i key={d.id} style={css({ '--team': d.team.color, '--k': k })}><img src={`/world/cars/${d.code}.webp`} onError={(e) => { const alt = `/world/cars/${PAINT[d.team.id] ?? 'ANT'}.webp`; if (!e.currentTarget.src.endsWith(alt)) e.currentTarget.src = alt }} alt="" width={1120} height={425} loading="lazy" decoding="async" /><b>{d.code}</b></i>)}</div> },
    { href: '/live', name: 'Live timing', what: "Gaps, tyres and win chances while the race runs. Replays when it doesn't.", go: 'Open timing', view: <ol className="w-tower">{top.slice(0, 8).map((d, k) => <li key={d.id} style={css({ '--team': d.team.color, '--k': k })}><b>{k + 1}</b><span>{d.code}</span><i /></li>)}</ol> },
    { href: '/telemetry', name: 'Telemetry', what: 'Put any laps since 2023 side by side and see where the time goes.', go: 'Compare laps', view: <Trace id={race.circuit.id} place={race.circuit.name} on={at === 3} /> },
    { href: '/car-lab', name: 'Car lab', what: 'More wing or more power? Change the car and time it.', go: 'Build a car', view: <div className="w-dials">{([['Wing', 72], ['Power', 40], ['Grip', 88], ['Weight', 55]] as const).map(([n, v], k) => <span key={n}>{n}<i style={css({ '--v': v / 100, '--k': k })} /></span>)}</div> },
    { href: '/what-if', name: 'What if', what: 'Change one result in any season since 1991 and see who becomes champion.', go: 'Rewrite a season', view: <div className="w-swap">{['P1', 'P2', 'P3'].map((x, k) => <i key={x} style={css({ '--k': k })}>{x}</i>)}</div> },
    { href: '/compare', name: 'Compare drivers', what: 'Two careers, every number, head to head.', go: 'Pick two drivers', view: <div className="w-duo">{top.slice(0, 2).map((d) => <i key={d.id} style={css({ '--team': d.team.color })}>{d.cutout && <img src={d.cutout.replace('w_880', 'w_560')} alt="" loading="lazy" />}<b>{d.code}</b></i>)}</div> },
  ]
  return (
    <section className="wrap band wall" aria-label="What you can do here">
      <ol className="channels">{items.map((x, i) => (
        <li key={x.name} className={i === at ? 'on' : ''}><Link href={x.href} onPointerEnter={(e) => { if (e.pointerType === 'mouse') setAt(i) }} onFocus={() => setAt(i)}><strong>{x.name}</strong><p>{x.what}</p></Link></li>))}</ol>
      <Link href={items[at].href} className="bigscreen" tabIndex={-1} aria-hidden>{items.map((x, i) => <div key={x.name} className={i === at ? 'show on' : 'show'}>{x.view}</div>)}<span className="slant">{items[at].go}</span></Link>
    </section>
  )
}
