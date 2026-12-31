import { CAR, Path, RealLap, Run } from './lap'

/** One slow-down on the lap. Numbered by order; these are speed dips, not official turn numbers. */
export type Turn = {
  n: number; i: number; s: number; t: number
  /** Where the driver starts slowing and where the speed is back, as sample numbers. */ a: number; b: number
  entry: number; min: number; exit: number; gear: number; stop: number; grip: number; radius: number; secs: number; brakeFor: number; right: boolean
}
export type Study = {
  /** Every column has one value per 0.1 s of the lap. */
  long: number[]; lat: number[]; sum: number[]; alt: number[]; grade: number[]
  /** Estimates from our car model. */ drag: number[]; down: number[]; power: number[]; caught: number[]
  length: number; turns: Turn[]
  sectors: { n: number; time: number; avg: number; top: number; from: number; to: number }[]
  gears: number[]; full: number; part: number; coast: number; brake: number; shifts: number; brakes: number; longest: number
  top: { v: number; s: number }; low: { v: number; s: number }; avg: number; climb: number; maxLat: number; maxStop: number; maxGo: number; rpm: number; work: number
}

const smooth = (a: ArrayLike<number>, w: number) => Array.from(a, (_, i) => { let s = 0, n = 0; for (let j = Math.max(0, i - w); j <= Math.min(a.length - 1, i + w); j++) { s += a[j]; n++ } return s / n })
const RHO = 1.2, G = 9.81

/** Everything the lap view can say about a lap, worked out once from its speed, pedals and path. */
export function study(run: Run, p: Path, real: RealLap | null): Study {
  const n = run.v.length, v = smooth(run.v, 2).map((x) => x / 3.6), N = p.n, wrap = (i: number) => ((i % N) + N) % N
  const bend = smooth(p.lk, 3), read = (a: ArrayLike<number>, i: number) => { const u = (run.start + run.s[i]) / p.step, k = Math.floor(u), f = u - k; return a[wrap(k)] * (1 - f) + a[wrap(k + 1)] * f }
  const long = smooth(v.map((_, i) => { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1); return (v[b] - v[a]) / ((b - a) * 0.1) / G }), 1)
  const kk = v.map((_, i) => read(bend, i)), lat = smooth(v.map((x, i) => Math.max(-6.5, Math.min(6.5, (x * x * kk[i]) / G))), 2)
  const alt = smooth(v.map((_, i) => read(p.y, i)), 2), low = Math.min(...alt), length = run.s[n - 1] - run.s[0]
  const grade = alt.map((_, i) => { const a = Math.max(0, i - 4), b = Math.min(n - 1, i + 4); return ((alt[b] - alt[a]) / Math.max(1, run.s[b] - run.s[a])) * 100 })
  const flat = v.map((x, i) => run.thr[i] > 97 && Math.abs(kk[i]) < 0.0014 && x > 55)
  const q = v.map((x) => 0.5 * RHO * x * x), drag = q.map((x, i) => (x * (flat[i] ? CAR.cdaStraight : CAR.cda) * v[i]) / 1000), down = q.map((x) => (x * CAR.cla) / G)
  // Power at the wheels: what it takes to change speed, climb and push through the air.
  const power = v.map((x, i) => (CAR.mass * G * (long[i] + grade[i] / 100 + 0.012) * x) / 1000 + drag[i])
  let sum = 0
  const caught = power.map((w, i) => { if (run.brk[i]) sum += (Math.min(CAR.ers, Math.max(0, -w)) * 0.1) / 1000; return sum })

  const turns: Turn[] = []
  let top = 0, at = -1
  const add = (from: number, i: number, to: number) => {
    let a = i; while (a > from && v[a - 1] >= v[a] - 0.02) a--
    let b = i; while (b < to && v[b + 1] >= v[b] - 0.02) b++
    const hold = Array.from({ length: b - a + 1 }, (_, j) => a + j), big = hold.reduce((m, j) => (Math.abs(lat[j]) > Math.abs(lat[m]) ? j : m), i), near = hold.filter((j) => Math.abs(j - i) < 12), k = Math.max(...near.map((j) => Math.abs(kk[j])))
    turns.push({ n: turns.length + 1, i, s: run.s[i], t: i / 10, a, b, entry: run.v[a], min: run.v[i], exit: run.v[b], gear: run.gear[i], stop: Math.max(0, -Math.min(...hold.map((j) => long[j]))), grip: Math.abs(lat[big]), radius: Math.min(999, 1 / Math.max(0.001, k)), secs: (b - a) / 10, brakeFor: hold.filter((j) => j <= i && run.brk[j]).reduce((m, j) => m + (run.s[Math.min(n - 1, j + 1)] - run.s[j]), 0), right: lat[big] > 0 })
  }
  for (let i = 0; i < n; i++) {
    if (at < 0) { if (v[i] > v[top]) top = i; else if (v[top] - v[i] > 3.3) at = i }
    else if (v[i] < v[at]) at = i
    else if (v[i] - v[at] > 3.3) { add(top, at, n - 1); top = i; at = -1 }
  }
  const share = (f: (i: number) => boolean) => v.filter((_, i) => f(i)).length / n, best = (a: number[], f: (x: number, y: number) => boolean) => a.reduce((m, x, i) => (f(x, a[m]) ? i : m), 0)
  const T = best(run.v, (x, y) => x > y), L = best(run.v, (x, y) => x < y)
  let hold = 0, longest = 0
  run.thr.forEach((x) => { hold = x > 97 ? hold + 1 : 0; longest = Math.max(longest, hold) })
  let t0 = 0
  const sectors = real?.sectors.every(Boolean) ? real.sectors.map((x, k) => { const a = Math.round(t0 * 10), b = Math.min(n - 1, Math.round((t0 += x!) * 10)), part = run.v.slice(a, b + 1); return { n: k + 1, time: x!, avg: ((run.s[b] - run.s[a]) / Math.max(0.1, (b - a) / 10)) * 3.6, top: Math.max(...part), from: a, to: b } }) : []
  return {
    long, lat, sum: long.map((x, i) => Math.hypot(x, lat[i])), alt: alt.map((x) => x - low), grade, drag, down, power, caught, length, turns, sectors,
    gears: Array.from({ length: 8 }, (_, g) => share((i) => run.gear[i] === g + 1)), full: share((i) => run.thr[i] > 97), brake: share((i) => !!run.brk[i]), coast: share((i) => run.thr[i] < 3 && !run.brk[i]), part: share((i) => run.thr[i] >= 3 && run.thr[i] <= 97 && !run.brk[i]),
    shifts: run.gear.filter((g, i) => i && g !== run.gear[i - 1]).length, brakes: run.brk.filter((b, i) => b && !run.brk[i - 1]).length, longest: longest / 10,
    top: { v: run.v[T], s: run.s[T] }, low: { v: run.v[L], s: run.s[L] }, avg: (length / run.time) * 3.6, climb: alt.reduce((a, x, i) => a + (i ? Math.max(0, x - alt[i - 1]) : 0), 0),
    maxLat: Math.max(...lat.map(Math.abs)), maxStop: -Math.min(...long), maxGo: Math.max(...long), rpm: Math.max(...run.rpm), work: power.reduce((a, w) => a + Math.max(0, w) * 0.0001, 0),
  }
}
