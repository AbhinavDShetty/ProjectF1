import * as THREE from 'three'
import type { LapFile, Run } from './lap'
import type { LapWorld } from './lapWorld'
import { plate } from './tag'
import { read } from './tel'

/** Made by backend/scripts/build_zones.py. All places are metres after the start line; a zone may run across the line. */
export type Zones = {
  length: number; start: number; sectors: [number, number]
  /** Straight mode zones of 2026: from, to, and how the FIA words the start. */ sm: [number, number, string][] | null
  /** Where the flap was open in the fastest dry qualifying lap of 2025 or 2024. */ drs: [number, number][]
  marks: [string, number, string][]; corners: [string, number][]
}
export type Kind = 'sm' | 'drs'
export type Layers = { zone: Kind | null; sectors: boolean }

export const SECTOR = ['#ff3120', '#3fb6ff', '#ffd012'], ZONE = '#35e07a', NAME: Record<Kind, string> = { sm: 'SM', drs: 'DRS' }

let all: Promise<Record<string, Zones>> | null = null
export const zonesOf = (id: string) => (all ??= fetch('/laps/zones.json').then((r) => { if (!r.ok) throw new Error(); return r.json() }).catch(() => { all = null; return {} })).then((z) => z[id] as Zones | undefined ?? null)

/** The kinds of zone this circuit has. */
export const kinds = (z: Zones): Kind[] => [...(z.sm?.length ? ['sm' as const] : []), ...(z.drs.length ? ['drs' as const] : [])]
export const spans = (z: Zones, k: Kind | null): [number, number][] => (!k ? [] : k === 'sm' ? (z.sm ?? []).map(([a, b]) => [a, b]) : z.drs)
/** Middle of a stretch that may run across the line. */
export const middle = ([a, b]: [number, number], L: number) => (a + ((b - a + L) % L) / 2) % L
export const thirds = (z: Zones): [number, number][] => [[0, z.sectors[0]], [z.sectors[0], z.sectors[1]], [z.sectors[1], z.length]]
export const within = (x: number, [a, b]: [number, number]) => (a <= b ? x >= a && x < b : x >= a || x < b)

const secs = (r: { s: number[] }) => r.s.map((_, i) => i / 10)

/**
 * Turns metres on the map into metres in a flown world. A measured circuit differs from the map by a few metres here and there,
 * so the way goes through time: the moment the lap passes the place on the map is the moment it passes it in the world.
 */
export function toWorld(file: LapFile, run: Run, length: number) {
  const a = file.lap, t = a && secs(a), q = secs(run), end = run.s[run.s.length - 1]
  return (m: number) => (a && t && a.s.length === run.s.length ? read(q, run.s, read(a.s, t, m)) : (m / length) * end)
}
/** When a lap reaches a place, in seconds. */
export const timeAt = (run: Run, m: number) => read(run.s, secs(run), m)

/** Zones and sectors painted on the road of a flown world: coloured lines along both edges, and a board at each start. */
export function paintZones(w: LapWorld, z: Zones, file: LapFile) {
  const place = toWorld(file, w.run, z.length), { path: p, lineAt, slopeAt, run } = w, ds = p.step, L = z.length
  const trash: { dispose(): void }[] = [], keep = <T extends { dispose(): void }>(x: T) => (trash.push(x), x)
  const mod = (i: number) => ((i % p.n) + p.n) % p.n, v = new THREE.Vector3(), full = p.n
  const u = (m: number) => (run.start + place(m)) / ds
  type Lane = (lo: number, hi: number) => [number, number]
  /** A strip of road between two places. Each lane says how far sideways it lies, given the two edges of the road. */
  const strip = (m: THREE.Material, [a, b]: [number, number], lanes: Lane[]) => {
    const pos: number[] = [], uv: number[] = [], ix: number[] = [], from = u(a); let to = u(b); if (to <= from) to += full
    for (const lane of lanes) for (let i = from, k = 0; ; i = Math.min(to, i + 1), k++) {
      const j = mod(Math.round(i)); lineAt(i, 0.035, v)
      const [o1, o2] = lane(...w.sides(i))
      for (const d of [o1, o2]) { pos.push(v.x + p.nx[j] * d, v.y + slopeAt(i) * d, v.z + p.nz[j] * d); uv.push((i - from) * ds, d === o1 ? 0 : 1) }
      if (k) { const q = pos.length / 3 - 4; ix.push(q, q + 1, q + 2, q + 2, q + 1, q + 3) }
      if (i >= to) break
    }
    const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix)
    const q = new THREE.Mesh(g, m); q.renderOrder = 3; return q
  }
  const flat = (color: string, opacity: number) => keep(new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -10 }))
  const line = flat(ZONE, 0.9), board = (text: string, color: string, solid: boolean, m: number) => { const s = plate(text, color, solid); keep(s.material); keep(s.material.map!); lineAt(u(m), 5.4, s.position); s.scale.set(5.4, 2.02, 1); s.renderOrder = 7; return s }
  const sets: Partial<Record<Kind | 'sectors', THREE.Group>> = {}
  for (const k of kinds(z)) {
    const g = (sets[k] = new THREE.Group())
    spans(z, k).forEach((x, i) => { g.add(strip(line, x, [(lo) => [lo + 0.66, lo + 1.02], (_, hi) => [hi - 1.02, hi - 0.66]]), board(`${NAME[k]} ${i + 1}`, ZONE, true, x[0])) })
  }
  const g = (sets.sectors = new THREE.Group())
  thirds(z).forEach((x, i) => { const m = flat(SECTOR[i], 0.95); g.add(strip(m, x, [(lo) => [lo + 0.2, lo + 0.5], (_, hi) => [hi - 0.5, hi - 0.2]]), strip(m, [x[0], (x[0] + 1.1) % L], [(lo, hi) => [lo + 0.2, hi - 0.2]]), board(`S${i + 1}`, SECTOR[i], false, (x[0] + 14) % L)) })
  const group = new THREE.Group(); group.add(...Object.values(sets))
  const inside = { sm: null, drs: null } as Record<Kind, [number, number][] | null>
  for (const k of kinds(z)) inside[k] = spans(z, k).map(([a, b]) => [mod(u(a)), mod(u(b))])
  return {
    group,
    show(l: Layers) { for (const k of ['sm', 'drs'] as const) if (sets[k]) sets[k].visible = l.zone === k; sets.sectors!.visible = l.sectors },
    /** Whether the wing may open at a path position, by the rules of that year. Nothing if the zones of that year are not known. */
    opens(year: number) { const a = inside[year >= 2026 ? 'sm' : 'drs']; return a && ((at: number) => a.some((x) => within(mod(at), x))) },
    dispose() { group.removeFromParent(); trash.forEach((x) => x.dispose()) },
  }
}
