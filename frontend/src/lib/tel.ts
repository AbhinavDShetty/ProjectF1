/** Types and sums shared by the telemetry and race pace pages. */
export type Lap = { n: number; at: number | null; t: number | null; s: (number | null)[]; trap: number | null; tyre: string | null; age: number | null; stint: number | null; out: boolean; /** Taken away by the stewards. */ del: boolean }
export type TelDriver = { number: number; code: string; name: string; team: string; color: string; laps: Lap[] }
export type Session = { key: number; name: string; place: string; year: number; race: boolean; track: number | null; rain: boolean; safety: { lap: number; text: string }[]; start: number; drivers: TelDriver[] }
export type Weekend = { key: number; place: string; country: string; sessions: { key: number; name: string; date: string; race: boolean }[] }
export type Trace = { t: number[]; d: number[]; v: number[]; thr: number[]; brk: number[]; /** Every time the brake was on, from and to, in seconds. */ on?: [number, number][]; gear: number[]; rpm: number[]; drs: number[]; x: number[]; y: number[]; z: number[]; /** 1 where the feed had nothing and the value is worked out. */ est?: number[] }

export const TYRE: Record<string, string> = { SOFT: '#ff3b30', MEDIUM: '#ffd012', HARD: '#f1efe9', INTERMEDIATE: '#3ecf6a', WET: '#3f94ff' }
/** Laps that were driven in one go: in qualifying the clock can run on for ten minutes in the garage. */
export const driven = (laps: Lap[]) => { const all = laps.filter((l) => l.t && l.at != null), top = Math.min(...all.map((l) => l.t!)); return all.filter((l) => l.t! < top * 2.2) }
export const median = (a: number[]) => { const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return !b.length ? NaN : b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2 }

/** Value of `col` at distance d. Distances rise, so a binary search is enough. */
export function read(d: number[], col: number[], x: number, hold = false) {
  let a = 0, b = d.length - 1
  while (b - a > 1) { const m = (a + b) >> 1; if (d[m] <= x) a = m; else b = m }
  return hold ? col[a] : col[a] + (col[b] - col[a]) * Math.max(0, Math.min(1, (x - d[a]) / (d[b] - d[a] || 1)))
}

/** Stretch a lap to a common length: wheel-speed distance drifts by up to a percent between laps. */
export const fit = (t: Trace, len: number): Trace => { const k = len / t.d.at(-1)!; return { ...t, d: t.d.map((x) => x * k) } }

/**
 * Makes every lap cross the two sector lines at the same place. Distance comes from wheel speed and drifts a little, which
 * looks like time won or lost; the official sector times say exactly when each car was there.
 */
export function pin(laps: Trace[], of: Lap[]): Trace[] {
  const len = laps[0].d.at(-1)!, marks = laps.map((t, i) => { const [a, b] = of[i].s; return a && b ? [read(t.t, t.d, a), read(t.t, t.d, a + b)] : null })
  if (laps.length < 2 || marks.some((m) => !m)) return laps
  const mid = [0, 1].map((k) => median(marks.map((m) => m![k])))
  if (marks.some((m) => m!.some((x, k) => Math.abs(x - mid[k]) > 400))) return laps
  return laps.map((t, i) => ({ ...t, d: t.d.map((x) => read([0, ...marks[i]!, len], [0, ...mid, len], x)) }))
}

const smooth = (a: number[], w: number) => a.map((_, i) => { let s = 0, n = 0; for (let j = -w; j <= w; j++) if (a[i + j] != null) { s += a[i + j]; n++ } return s / n })

/** Forces in g worked out from speed changes and the path driven. */
export function forces(t: Trace) {
  const v = smooth(t.v, 1).map((x) => x / 3.6), x = smooth(t.x, 2), y = smooth(t.y, 2), n = v.length
  const long = v.map((_, i) => { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1); return (v[b] - v[a]) / (t.t[b] - t.t[a] || 1) / 9.81 })
  const lat = v.map((s, i) => {
    if (i < 3 || i > n - 4) return 0
    const a = Math.atan2(y[i] - y[i - 3], x[i] - x[i - 3]), b = Math.atan2(y[i + 3] - y[i], x[i + 3] - x[i])
    const turn = ((b - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI
    return Math.max(-6.5, Math.min(6.5, (s * turn) / (t.t[i + 3] - t.t[i]) / 9.81))
  })
  return { long: smooth(long, 1), lat: smooth(lat, 1) }
}

/** Slowest points of each corner on the reference lap: a dip of at least 12 km/h on both sides. */
export function corners(t: Trace) {
  const v = smooth(t.v, 1), out: number[] = []
  let top = v[0], low = Infinity, at = -1
  for (let i = 0; i < v.length; i++) {
    if (at < 0) { if (v[i] > top) top = v[i]; else if (top - v[i] > 12) { at = i; low = v[i] } }
    else if (v[i] < low) { low = v[i]; at = i } else if (v[i] - low > 12) { out.push(at); at = -1; top = v[i]; low = Infinity }
  }
  return out.map((i) => t.d[i])
}
