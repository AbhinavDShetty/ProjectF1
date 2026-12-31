import * as THREE from 'three'

/** Trackside objects for circuits with measured positions. Shapes are our own; only places and sizes are measured. */
type Kit = {
  group: THREE.Object3D; keep: <T extends { dispose(): void }>(x: T) => T
  near(x: number, z: number): { d: number; i: number; y: number }; ground(x: number, z: number): number
  P(u: number, lat: number, h: number, out?: THREE.Vector3): THREE.Vector3; H(u: number): number; roomAt(s: number, u: number): number
  ds: number; n: number; wrap(i: number): number; half: Float64Array
}

const quads = (k: Kit, mat: THREE.Material, cast = true) => {
  const pos: number[] = [], uv: number[] = []
  return {
    /** Four corners in order round the face, with a picture coordinate for each. */
    add(a: number[][], t: number[][] = [[0, 0], [1, 0], [1, 1], [0, 1]]) { for (const i of [0, 1, 2, 0, 2, 3]) { pos.push(...a[i]); uv.push(...t[i]) } },
    done() {
      if (!pos.length) return
      const g = k.keep(new THREE.BufferGeometry())
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pos.length).fill(1), 3))
      g.computeVertexNormals()
      const m = new THREE.Mesh(g, mat); m.castShadow = cast; m.receiveShadow = true; k.group.add(m)
    },
  }
}

/** Direction from a box to the road: turns box coordinates (along, away from road, up) into the world. */
const frame = (k: Kit, [x, z, , d, a]: number[]) => {
  const c = Math.cos(a), e = Math.sin(a)
  const f = k.near(x - e * (d + 2), z + c * (d + 2)).d < k.near(x + e * (d + 2), z - c * (d + 2)).d ? -1 : 1
  return (l: number, o: number, y: number) => [x + c * l - e * f * o, y, z + e * l + c * f * o]
}

/** Grandstands: rows of people rising away from the road, a roof on the tall ones. */
export function seating(k: Kit, list: number[][], m: { crowd: THREE.Material; dark: THREE.Material; roof: THREE.Material }) {
  const seats = quads(k, m.crowd), steel = quads(k, m.dark), roof = quads(k, m.roof)
  for (const b of list) {
    const [x, z, l, d, , lo, hi] = b, w = frame(k, b), q = k.near(x, z), h = hi - lo
    const base = q.i >= 0 ? Math.max(lo, q.y - 3) : lo, foot = Math.min(base, k.ground(x, z)) - 3
    const covered = h > 9.5 && d > 6, top = base + (covered ? h * 0.68 : h * 0.92), first = base + Math.min(1.9, h * 0.25), rows = Math.max(3, Math.round((d * 2) / 0.95)), deep = (d * 2) / rows, up = (top - first) / rows
    for (let i = 0; i < rows; i++) {
      const o = -d + i * deep, y = first + i * up, v = (i % 16) / 16, len = (2 * l) / 13.5, r = ((i * 37) % 11) / 11
      seats.add([w(-l, o, y), w(l, o, y), w(l, o, y + up), w(-l, o, y + up)], [[r, v], [r + len, v], [r + len, v + 0.012], [r, v + 0.012]])
      seats.add([w(-l, o + deep * 0.5, y + up), w(l, o + deep * 0.5, y + up), w(l, o + deep * 0.72, y + up + 0.86), w(-l, o + deep * 0.72, y + up + 0.86)], [[r, v + 0.012], [r + len, v + 0.012], [r + len, v + 0.0625], [r, v + 0.0625]])
    }
    steel.add([w(-l, -d, foot), w(l, -d, foot), w(l, -d, first), w(-l, -d, first)])
    steel.add([w(-l, d, foot), w(l, d, foot), w(l, d, top + 1), w(-l, d, top + 1)])
    for (const s of [-l, l]) steel.add([w(s, -d, foot), w(s, d, foot), w(s, d, top + 1), w(s, -d, first)])
    if (covered) {
      const y = base + h
      for (const t of [0, -0.35]) roof.add([w(-l - 0.5, -d * 0.75, y + t), w(l + 0.5, -d * 0.75, y + t), w(l + 0.5, d + 0.6, y - 1 + t), w(-l - 0.5, d + 0.6, y - 1 + t)])
      roof.add([w(-l - 0.5, -d * 0.75, y - 0.7), w(l + 0.5, -d * 0.75, y - 0.7), w(l + 0.5, -d * 0.75, y), w(-l - 0.5, -d * 0.75, y)])
      for (let s = -l; s <= l + 0.1; s += (2 * l) / Math.max(1, Math.round(l / 5))) { steel.add([w(s - 0.15, d, top), w(s + 0.15, d, top), w(s + 0.15, d, y - 1), w(s - 0.15, d, y - 1)]); steel.add([w(s, d * 0.2, top - 2), w(s, d * 0.2 + 0.3, top - 2), w(s, d * 0.2 + 0.3, y - 0.8), w(s, d * 0.2, y - 0.8)]) }
    }
  }
  seats.done(); steel.done(); roof.done()
}

/** Garages below, glass above, a flat roof reaching over the pit lane, and the lane itself. */
export function pitBuilding(k: Kit, b: number[], m: { front: THREE.Material; roof: THREE.Material; dark: THREE.Material; road: THREE.Texture }) {
  const [x, z, l, d, , lo] = b, w = frame(k, b), q = k.near(x, z), y = Math.max(lo, q.i >= 0 ? q.y - 1 : lo), top = y + 11.5
  const face = quads(k, m.front), roof = quads(k, m.roof)
  for (const o of [-d + 5, d]) face.add([w(-l, o, y), w(l, o, y), w(l, o, top), w(-l, o, top)], [[0, 0], [(2 * l) / 7, 0], [(2 * l) / 7, 1], [0, 1]])
  for (const s of [-l, l]) face.add([w(s, -d + 5, y), w(s, d, y), w(s, d, top), w(s, -d + 5, top)], [[0, 0.5], [2, 0.5], [2, 1], [0, 1]])
  for (const [t, f] of [[top + 0.8, -d + 0.5], [top, -d + 0.5]]) roof.add([w(-l - 1, f, t), w(l + 1, f, t), w(l + 1, d + 0.5, t), w(-l - 1, d + 0.5, t)])
  roof.add([w(-l - 1, -d + 0.5, top), w(l + 1, -d + 0.5, top), w(l + 1, -d + 0.5, top + 0.8), w(-l - 1, -d + 0.5, top + 0.8)])
  face.done(); roof.done()
  if (q.i < 0) return
  const lane = quads(k, k.keep(new THREE.MeshStandardMaterial({ map: m.road, color: '#c9c9cc', roughness: 0.9, side: THREE.DoubleSide })), false), v = new THREE.Vector3(), c = k.P(q.i, 1, 0).sub(k.P(q.i, 0, 0)), s = c.x * (x - k.P(q.i, 0, 0).x) + c.z * (z - k.P(q.i, 0, 0).z) > 0 ? 1 : 0, g = s ? 1 : -1, span = Math.ceil((l + 70) / k.ds)
  const at = (u: number, side: number) => {
    const a = k.H(u) + k.roomAt(s, u) + 0.35, far = q.d - d + 5.5, out = Math.min(1, (span - Math.abs(u - q.i)) / (70 / k.ds)), e = side ? Math.max(a + 0.5, a + (far - a) * Math.min(1, out * 1.4)) : a
    k.P(u, g * e, 0.02, v); return [v.x, side ? Math.max(y + 0.05, v.y - 1) * out + v.y * (1 - out) : v.y, v.z]
  }
  for (let u = q.i - span; u < q.i + span; u += 2) lane.add([at(u, 0), at(u + 2, 0), at(u + 2, 1), at(u, 1)], [[0, (u * k.ds) / 5], [0, ((u + 2) * k.ds) / 5], [3, ((u + 2) * k.ds) / 5], [3, (u * k.ds) / 5]])
  lane.done()
}

/** The old banked oval, on its concrete legs. It bridges the road where the two cross. */
export function oval(k: Kit, rows: number[][], concrete: THREE.Texture) {
  const mat = k.keep(new THREE.MeshStandardMaterial({ map: concrete, color: '#e2dccd', roughness: 0.95, side: THREE.DoubleSide })), deck = quads(k, mat), leg = quads(k, mat)
  const pts = rows.map(([a, b, h, c, d, e]) => { const lift = Math.max(0, k.ground(a, b) + 0.15 - h); return [[a, h + lift, b], [c, e + lift, d]] })
  const open = (q: number[]) => { const t = k.near(q[0], q[2]); return t.i >= 0 && t.d < k.half[t.i] + 4.5 }
  let run = 0
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = pts[i], [c, d] = pts[i + 1], l = Math.hypot(c[0] - a[0], c[2] - a[2]); if (l > 110) continue
    const e = run + l, mid = (p: number[], q: number[], f: number, sag: number) => [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f - sag, p[2] + (q[2] - p[2]) * f]
    // The banking steepens towards the top.
    const f1 = mid(a, b, 0.5, 1.1), f2 = mid(c, d, 0.5, 1.1)
    deck.add([a, c, f2, f1], [[0, run / 6], [0, e / 6], [1, e / 6], [1, run / 6]]); deck.add([f1, f2, d, b], [[1, run / 6], [1, e / 6], [2, e / 6], [2, run / 6]])
    const steps = Math.max(1, Math.round(l / 5))
    for (let j = 0; j < steps; j++) for (const [p, q, thick] of [[b, d, 1.2], [a, c, 0.6]] as [number[], number[], number][]) {
      const s = mid(p, q, j / steps, 0), t = mid(p, q, (j + 1) / steps, 0), free = open(s) || open(t), y0 = free ? s[1] - thick : Math.min(s[1], k.ground(s[0], s[2])) - 1, y1 = free ? t[1] - thick : Math.min(t[1], k.ground(t[0], t[2])) - 1
      leg.add([[s[0], y0, s[2]], [t[0], y1, t[2]], t, s], [[(j * 5) / 4, 0], [((j + 1) * 5) / 4, 0], [((j + 1) * 5) / 4, 1], [(j * 5) / 4, 1]])
      if (thick > 1) leg.add([s, t, [t[0], t[1] + 0.9, t[2]], [s[0], s[1] + 0.9, s[2]]])
    }
    run = e
  }
  deck.done(); leg.done()
}

/** Footbridges and gantries at their measured places and heights. */
export function bridges(k: Kit, list: [number, number, number, string][], m: { dark: THREE.Material; roof: THREE.Material; ads: THREE.Material }) {
  for (const [u, , low, what] of list) {
    if (what === 'serraglio' || what === 'billboards') continue
    const foot = what !== 'metals', a = k.H(u) + Math.min(14, k.roomAt(0, u)) + 1.2, b = k.H(u) + Math.min(14, k.roomAt(1, u)) + 1.2, g = new THREE.Group(), y = Math.max(5, low), dz = foot ? 3 : 0.7
    const box = (w: number, h: number, d: number, x: number, yy: number, mt: THREE.Material) => { const q = new THREE.Mesh(k.keep(new THREE.BoxGeometry(w, h, d)), mt); q.position.set(x, yy, 0); q.castShadow = true; g.add(q) }
    // The group looks along the road, so its x axis points left.
    for (const x of [a, -b]) box(foot ? 1.2 : 0.4, y + (foot ? 3 : 1) + 3, dz, x, (y + (foot ? 3 : 1) - 3) / 2, m.dark)
    box(a + b, foot ? 0.5 : 0.9, dz, (a - b) / 2, y + 0.3, m.dark)
    if (foot) {
      box(a + b, 0.2, dz + 0.5, (a - b) / 2, y + 3.1, m.roof)
      for (const z of [-dz / 2 - 0.06, dz / 2 + 0.06]) { const q = new THREE.PlaneGeometry(a + b, 1.5), t = q.attributes.uv as THREE.BufferAttribute; for (let i = 0; i < t.count; i++) t.setX(i, (t.getX(i) * (a + b)) / 12 / 1.4); const o = new THREE.Mesh(k.keep(q), m.ads); if (z < 0) o.rotation.y = Math.PI; o.position.set((a - b) / 2, y + 1.15, z); g.add(o) }
    }
    k.P(u, 0, 0, g.position); const p = k.P(u - 0.5, 0, 0), q = k.P(u + 0.5, 0, 0); g.rotation.y = Math.atan2(q.x - p.x, q.z - p.z); k.group.add(g)
  }
}
