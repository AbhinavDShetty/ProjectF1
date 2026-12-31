/** Fastest-lap file for a circuit, and the geometry and physics built on it. */
export type RealLap = {
  time: number; sectors: (number | null)[]; trap: number | null; year: number; session: string; date: string; tyre: string | null
  code: string; name: string; number: number; team: string; color: string; start: number
  s: number[]; v: number[]; gear: number[]; thr: number[]; brk: number[]; rpm: number[]
}
export type LapFile = { length: number; half: number; line: number[]; lap: RealLap | null }
/** A lap sampled every 0.1 s, from telemetry or from the simulator. */
export type Run = { time: number; start: number; s: number[]; v: number[]; gear: number[]; thr: number[]; brk: number[]; rpm: number[] }

export type Path = { n: number; step: number; x: Float64Array; z: Float64Array; y: Float64Array; nx: Float64Array; nz: Float64Array; off: Float64Array; k: Float64Array; lk: Float64Array }

const wrap = (i: number, n: number) => ((i % n) + n) % n

/** Centre line, sideways normals, racing line and its curvature, every ~4 m. `track` is [x, y, z] in metres. */
/** Measured road: centre, height, half width, slope to the right and racing line, one value per path point. */
export type Survey = {
  x: number[]; y: number[]; z: number[]; half: number[]; slope: number[]; line: number[]; reach: number
  /** Metres to move the measured lap so its slow points sit in the corners. */
  shift: number
  kerb: number[][]; wall: number[][]; kind: number[][]; wire: number[][]; tree: number[][]; drop: number[][]
  stands: number[][]; pits: number[][]; over: [number, number, number, string][]; bank: number[][][]
}
export function makePath(track: number[][], file: LapFile, sv?: Survey | null): Path {
  const n = file.line.length, T = track.length
  const p = { n, step: file.length / n } as Path
  for (const k of ['x', 'y', 'z', 'nx', 'nz', 'k', 'lk'] as const) p[k] = new Float64Array(n)
  p.off = Float64Array.from(file.line)
  const d = [0]
  for (let i = 0; i < T; i++) { const a = track[i], b = track[(i + 1) % T]; d.push(d[i] + Math.hypot(b[0] - a[0], b[2] - a[2])) }
  for (let i = 0, j = 0; i < n; i++) {
    const s = (i / n) * d[T]
    while (d[j + 1] < s) j++
    const u = (s - d[j]) / (d[j + 1] - d[j] || 1)
    const q = [j - 1, j, j + 1, j + 2].map((m) => track[wrap(m, T)])
    for (const [key, c] of [['x', 0], ['y', 1], ['z', 2]] as const) { // Catmull-Rom
      const [a, b, e, f] = q.map((v) => v[c])
      p[key][i] = b + 0.5 * u * (e - a + u * (2 * a - 5 * b + 4 * e - f + u * (3 * (b - e) + f - a)))
    }
  }
  if (sv) { p.x.set(sv.x); p.y.set(sv.y); p.z.set(sv.z); p.off.set(sv.line) }
  for (let i = 0; i < n; i++) {
    const a = wrap(i - 1, n), b = wrap(i + 1, n)
    const dx = p.x[b] - p.x[a], dz = p.z[b] - p.z[a], l = Math.hypot(dx, dz) || 1
    p.nx[i] = -dz / l; p.nz[i] = dx / l
  }
  const bend = (f: (i: number) => [number, number], w: number) => {
    const out = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const [ax, az] = f(wrap(i - w, n)), [bx, bz] = f(i), [cx, cz] = f(wrap(i + w, n))
      const a = Math.hypot(bx - ax, bz - az), b = Math.hypot(cx - bx, cz - bz), c = Math.hypot(cx - ax, cz - az)
      out[i] = (2 * ((bx - ax) * (cz - az) - (bz - az) * (cx - ax))) / (a * b * c || 1)
    }
    return out
  }
  p.k = bend((i) => [p.x[i], p.z[i]], 4)
  p.lk = bend((i) => [p.x[i] + p.nx[i] * p.off[i], p.z[i] + p.nz[i] * p.off[i]], 4)
  return p
}

export type Car = { mass: number; ice: number; ers: number; energy: number; cla: number; cda: number; cdaStraight: number; grip: number }
/** Ballpark 2026 car with a driver and qualifying fuel. The aero and grip numbers are fitted, not published. */
export const CAR: Car = { mass: 775, ice: 400, ers: 350, energy: 7, cla: 5.5, cda: 1.2, cdaStraight: 0.86, grip: 1.6 }
const RHO = 1.2, G = 9.81
export const TOPS = [95, 130, 165, 200, 238, 278, 318, 360] // km/h at the change-up point of each gear

/** Electric power allowed at a speed (km/h) under the 2026 taper. */
export const taper = (v: number, max: number) => Math.max(0, Math.min(max, v < 340 ? 1800 - 5 * v : 6900 - 20 * v))

/**
 * Quasi-steady lap: corner speed from grip and downforce, then braking backwards and power forwards.
 * Simple on purpose: no tyre temperatures, no weight transfer, no banking.
 */
export function simulate(p: Path, car: Car): Run & { used: number; vs: Float64Array } {
  const { n } = p, ds = p.step
  // Map lines are slightly angular, so take curvature averaged over about 30 m.
  const k = new Float64Array(n)
  for (let i = 0; i < n; i++) { let a = 0; for (let j = -3; j <= 3; j++) a += Math.abs(p.lk[wrap(i + j, n)]); k[i] = Math.max(1e-5, a / 7) }
  const cap = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const free = car.mass * k[i] - 0.5 * RHO * car.cla * car.grip
    cap[i] = free <= 0 ? 105 : Math.min(105, Math.sqrt((car.grip * car.mass * G) / free))
  }
  const left = (v: number, i: number) => { // grip left over for braking or traction, m/s²
    const max = car.grip * (G + (0.5 * RHO * car.cla * v * v) / car.mass), lat = v * v * k[i]
    return Math.sqrt(Math.max(0, max * max - lat * lat))
  }
  const solve = (deploy: number) => {
    const v = Float64Array.from(cap)
    for (let i = 2 * n; i > 0; i--) {
      const a = i % n, b = (i - 1) % n
      v[b] = Math.min(v[b], Math.sqrt(v[a] ** 2 + 2 * ds * (left(v[a], a) + (0.5 * RHO * car.cda * v[a] ** 2) / car.mass)))
    }
    let used = 0
    const start = v.indexOf(Math.min(...v))
    for (let j = 0; j < n; j++) {
      const a = (start + j) % n, b = (a + 1) % n, u = v[a]
      const cda = k[a] < 0.0012 ? car.cdaStraight : car.cda
      const elec = Math.min(deploy, 1) * taper(u * 3.6, car.ers)
      const push = Math.min(((car.ice + elec) * 0.95e3) / Math.max(u, 8), left(u, a) * car.mass * 0.6)
      const next = Math.sqrt(Math.max(25, u * u + 2 * ds * ((push - 0.5 * RHO * cda * u * u) / car.mass - 0.12)))
      if (next < v[b]) { v[b] = next; used += (elec * ds) / u / 1000 }
    }
    return { v, used }
  }
  // Spread the energy: lower the deployment level until a lap uses no more than allowed.
  let lo = 0, hi = 1, r = solve(1)
  if (r.used > car.energy) { for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2; r = solve(m); if (r.used > car.energy) hi = m; else lo = m } r = solve(lo) }
  const run: Run & { used: number; vs: Float64Array } = { time: 0, start: 0, s: [], v: [], gear: [], thr: [], brk: [], rpm: [], used: r.used, vs: r.v }
  let t = 0, tick = 0
  for (let i = 0; i <= n; i++) {
    const a = r.v[i % n], b = r.v[(i + 1) % n], dt = ds / ((a + b) / 2)
    while (tick <= t + dt && i < n) {
      const v = a + (b - a) * ((tick - t) / dt), kmh = v * 3.6, acc = (b * b - a * a) / (2 * ds)
      let g = TOPS.findIndex((x) => kmh < x); if (g < 0) g = 7
      run.s.push((i + (tick - t) / dt) * ds); run.v.push(kmh); run.gear.push(g + 1)
      run.thr.push(acc < -3 ? 0 : acc > 0.4 || k[i % n] < 0.001 ? 100 : 45); run.brk.push(acc < -6 ? 1 : 0)
      run.rpm.push(Math.max(6000, (kmh / TOPS[g]) * 12000)); tick += 0.1
    }
    if (i < n) t += dt
  }
  run.time = t
  return run
}

/** Value of a 0.1 s series at time t. */
export const at = (a: number[], t: number) => {
  const q = Math.max(0, Math.min(a.length - 1.001, t * 10)), i = Math.floor(q)
  return a[i] + (a[i + 1] - a[i]) * (q - i)
}
export const step = (a: number[], t: number) => a[Math.max(0, Math.min(a.length - 1, Math.floor(t * 10)))]
