import type { RealLap } from './lap'
import type { Lap, Session, TelDriver, Trace } from './tel'

/** One lap someone picked, with its telemetry. */
export type Picked = { session: Session; driver: TelDriver; lap: Lap; trace: Trace }
export type Line = { x: ArrayLike<number>; z: ArrayLike<number>; step: number }

const smooth = (a: number[], sigma: number) => {
  const w = Math.ceil(sigma * 3), k = Array.from({ length: w * 2 + 1 }, (_, i) => Math.exp(-((i - w) ** 2) / (2 * sigma * sigma)))
  return a.map((_, i) => { let s = 0, n = 0; for (let j = -w; j <= w; j++) { const q = k[j + w]; s += q * a[Math.max(0, Math.min(a.length - 1, i + j))]; n += q } return s / n })
}
const between = (xs: number[], ys: number[], x: number) => {
  let a = 0, b = xs.length - 1
  while (b - a > 1) { const m = (a + b) >> 1; if (xs[m] <= x) a = m; else b = m }
  return ys[a] + (ys[b] - ys[a]) * Math.max(0, Math.min(1, (x - xs[a]) / (xs[b] - xs[a] || 1)))
}

/** Metres from the line at each sample. Wheel speed gives smooth motion; the car's measured position stops it drifting. */
function place(line: Line, trace: Trace, start: number | null) {
  const n = line.x.length, L = n * line.step, D = trace.d[trace.d.length - 1], m = trace.d.length, wrap = (i: number) => ((i % n) + n) % n
  if (D / L < 0.93 || D / L > 1.07) throw new Error('does not cover this track')
  const s0 = trace.d.map((d) => (d * L) / D), px = trace.x, pz = trace.y.map((y) => -y)
  const spot = (s: number): [number, number] => { const u = s / line.step, i = Math.floor(u), f = u - i, a = wrap(i), b = wrap(i + 1); return [line.x[a] + (line.x[b] - line.x[a]) * f, line.z[a] + (line.z[b] - line.z[a]) * f] }
  // Turn, scale and shift (never mirror) that lays the measured positions on the line, by least squares.
  const lay = (to: [number, number][], each = 1) => {
    let c = 0, ax = 0, az = 0, bx = 0, bz = 0
    for (let j = 0; j < m; j += each) { c++; ax += px[j]; az += pz[j]; bx += to[j][0]; bz += to[j][1] }
    ax /= c; az /= c; bx /= c; bz /= c
    let re = 0, im = 0, q = 0
    for (let j = 0; j < m; j += each) { const x = px[j] - ax, z = pz[j] - az, X = to[j][0] - bx, Z = to[j][1] - bz; re += x * X + z * Z; im += x * Z - z * X; q += x * x + z * z }
    re /= q; im /= q
    const at = (j: number): [number, number] => { const x = px[j] - ax, z = pz[j] - az; return [bx + re * x - im * z, bz + im * x + re * z] }
    let err = 0
    for (let j = 0; j < m; j += each) { const w = at(j); err += Math.hypot(w[0] - to[j][0], w[1] - to[j][1]) }
    return { at, err: err / c }
  }
  if (start == null) { // no start line on this map: try every place for it
    let best = Infinity
    for (let s = 0; s < L; s += 15) { const e = lay(s0.map((d) => spot(d + s)), 4).err; if (e < best) { best = e; start = s } }
  }
  const from = start!
  let prog = s0, fit = lay(s0.map((d) => spot(from + d)))
  for (let k = 0; k < 12; k++) {
    const reach = k < 4 ? 90 : 45
    prog = prog.map((g, j) => {
      const [x, z] = fit.at(j), mid = Math.round((from + g) / line.step), w = Math.ceil(reach / line.step)
      let best = Infinity, out = g
      for (let i = mid - w; i < mid + w; i++) {
        const a = wrap(i), b = wrap(i + 1), dx = line.x[b] - line.x[a], dz = line.z[b] - line.z[a], f = Math.max(0, Math.min(1, ((x - line.x[a]) * dx + (z - line.z[a]) * dz) / (dx * dx + dz * dz || 1)))
        const e = (x - line.x[a] - dx * f) ** 2 + (z - line.z[a] - dz * f) ** 2
        if (e < best) { best = e; out = (i + f) * line.step - from }
      }
      return out
    })
    fit = lay(prog.map((g) => spot(from + g)))
  }
  if (fit.err > 12) throw new Error('does not match this track')
  // Positions and speeds run on clocks that differ by up to a few tenths, which shows as a gap that follows the speed up and down.
  // Only the quick changes count: wheel speed drifts too, but slowly.
  const gap = prog.map((g, j) => g - s0[j]), v = trace.v.map((x) => x / 3.6), quick = (a: number[]) => { const b = smooth(a, 20); return a.map((x, i) => x - b[i]) }, dg = quick(gap), dv = quick(v)
  const late = Math.max(-0.6, Math.min(0.6, dg.reduce((a, g, j) => a + g * dv[j], 0) / (dv.reduce((a, x) => a + x * x, 0) || 1)))
  const soft = smooth(gap.map((g, j) => g - late * v[j]), 6), T = trace.t[m - 1]
  let top = 0
  // `off` is where the car really was when its lap began, against the place asked for.
  return { start: from, off: soft[0], s: soft.map((g, j) => (top = Math.max(top, Math.min(L, s0[j] + g - soft[0] - (soft[m - 1] - soft[0]) * (trace.t[j] / T))))) }
}

/** The lap as its clock should have had it: `d` seconds of the recording moved, so that it begins on the line. */
function shift(row: { s: number[] }, q: Trace, d: number, L: number) {
  const T = q.t[q.t.length - 1], on = q.on ?? null
  const at = (c: number[], t: number) => between(q.t, c, t)
  // Before the first and after the last moment of the recording the car runs on at the speed it had.
  const s = q.t.map((t) => { const u = t + d, e = u < 0 ? (u * q.v[0]) / 3.6 : u > T ? ((u - T) * q.v[q.v.length - 1]) / 3.6 : 0; return at(row.s, u) + e }), a = s[0], b = s[s.length - 1]
  return {
    s: s.map((x) => Math.max(0, Math.min(L, ((x - a) * L) / (b - a)))), v: q.t.map((t) => at(q.v, t + d)), thr: q.t.map((t) => at(q.thr, t + d)), rpm: q.t.map((t) => at(q.rpm, t + d)),
    braking: (t: number) => (on ? on.some(([x, y]) => t + d >= x && t + d < y) : !!q.brk[Math.max(0, Math.min(q.brk.length - 1, Math.round((t + d) * 5)))]),
    gear: (t: number) => q.gear[Math.max(0, Math.min(q.gear.length - 1, Math.floor((t + d) * 5 + 1e-6)))],
  }
}

/**
 * Puts laps from any sessions on one circuit, all starting at the same line. Where official sector times exist,
 * every car is made to cross the two sector lines at the same place, so the gaps there are exact.
 */
export function fitLaps(line: Line, start: number | null, all: Picked[]): { laps: RealLap[]; spread: number[] } {
  const L = line.x.length * line.step, rows: ReturnType<typeof place>[] = []
  for (const p of all) {
    try { rows.push(place(line, p.trace, start ?? rows[0]?.start ?? null)) }
    catch (e) { throw new Error(`The data for ${p.driver.name}, lap ${p.lap.n}, ${(e as Error).message}. Pick another lap.`) }
  }
  // The timing clock and the car's clock differ by up to half a second from lap to lap, which would put a car's braking and its
  // corners tens of metres from everybody else's. All of them crossed the same line, so that is where each lap is made to begin.
  const offs = rows.map((r) => r.off).sort((a, b) => a - b), line0 = (offs[(offs.length - 1) >> 1] + offs[offs.length >> 1]) / 2, from = (((rows[0].start + line0) % L) + L) % L
  const moved = rows.map((r, i) => shift(r, all[i].trace, Math.max(-0.6, Math.min(0.6, ((line0 - r.off) / Math.max(20, all[i].trace.v[0] / 3.6)))), L))
  const marks = all.map((p, i) => { const [a, b] = p.lap.s; return a && b ? [between(p.trace.t, moved[i].s, a), between(p.trace.t, moved[i].s, a + b)] : null })
  const have = marks.filter((m) => !!m), mid = [0, 1].map((k) => have.reduce((a, m) => a + m[k], 0) / (have.length || 1))
  const spread = [0, 1].map((k) => Math.max(0, ...have.map((m) => Math.abs(m[k] - mid[k]))))
  const laps = all.map((p, i): RealLap => {
    const { trace: q, lap, driver: d, session: w } = p, r = moved[i], m = marks[i], t = q.t
    const s = m && Math.max(...spread) < 80 ? r.s.map((x) => between([0, m[0], m[1], L], [0, mid[0], mid[1], L], x)) : r.s
    const grid = Array.from({ length: Math.floor(lap.t! * 10) + 1 }, (_, j) => j / 10), flow = (c: number[]) => grid.map((x) => between(t, c, x))
    return {
      time: lap.t!, sectors: lap.s, trap: lap.trap, year: w.year, session: w.name, date: '', tyre: lap.tyre, code: d.code, name: d.name, number: d.number, team: d.team, color: d.color, start: from,
      s: flow(s), v: flow(r.v), gear: grid.map(r.gear), thr: flow(r.thr), brk: grid.map((x) => +r.braking(x + 0.05)), rpm: flow(r.rpm), est: q.est ? q.est.reduce((m, e) => m + e, 0) / q.est.length : 0,
    }
  })
  return { laps, spread }
}
