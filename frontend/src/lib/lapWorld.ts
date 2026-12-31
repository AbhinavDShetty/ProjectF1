import * as THREE from 'three'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'
import { buildCar } from './car'
import { cubic, makeDriver } from './driver'
import { at, CAR, LapFile, makePath, Path, RealLap, Run, simulate, Survey } from './lap'
import { bridges, oval, pitBuilding, seating } from './surveyed'

export type View = 'chase' | 'onboard' | 'heli' | 'tv'
export type Place = { size: number; grid: number; h: number[]; water: number | null; track: number[][]; buildings: number[][] }
const rand = (n: number) => { const x = Math.sin(n * 91.7) * 43758.5453; return x - Math.floor(x) }
/** Circuits with a measured road and trackside in /public/survey. */
const SURVEYED = new Set(['monza'])
const DESERT = new Set(['bahrain', 'jeddah', 'lusail', 'yas-marina', 'las-vegas', 'kyalami'])

/** Draw a small tiling picture in code. */
function draw(w: number, h: number, f: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas'); c.width = w; c.height = h
  f(c.getContext('2d')!)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace
  return t
}

/**
 * The circuit at real size, in metres, as a scene of its own: road, kerbs, run-off, barriers, stands,
 * the real buildings, woods and hills around it, and a car driving the lap.
 */
export async function makeLapWorld(id: string, place: Place, kinds: Uint8ClampedArray, file: LapFile, street: boolean) {
  const group = new THREE.Scene(), bin: { dispose(): void }[] = []
  const keep = <T extends { dispose(): void }>(x: T) => (bin.push(x), x)
  const desert = DESERT.has(id), track = place.track
  const sv: Survey | null = SURVEYED.has(id) ? await fetch(`/survey/${id}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null
  const p: Path = makePath(track, file, sv), { n, step: ds } = p
  const half = sv ? Float64Array.from(sv.half) : new Float64Array(n).fill(file.half), slope = sv ? Float64Array.from(sv.slope) : new Float64Array(n)
  const real: RealLap | null = file.lap && sv ? { ...file.lap, start: file.lap.start + sv.shift } : file.lap
  const run: Run = real ?? simulate(p, CAR)
  const wrap = (i: number) => ((i % n) + n) % n

  // ---- pictures and light
  const tl = new THREE.TextureLoader()
  const pic = async (f: string, colour = true) => { const t = keep(await tl.loadAsync(`/world/${f}.webp`)); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 12; if (colour) t.colorSpace = THREE.SRGBColorSpace; return t }
  const [road, roadN, grass, grassN, gravel, concrete, leaves, sky, light, model] = await Promise.all([
    pic('asphalt_diff'), pic('asphalt_nor', false), pic('grass_diff'), pic('grass_nor', false), pic('gravel_diff'), pic('concrete_diff'), pic('trees'), pic('sky'),
    new HDRLoader().loadAsync('/world/sky.hdr'), buildCar(real?.team ?? '', real?.color ?? '#ff3120', real?.tyre ?? 'SOFT', real?.number ?? 26),
  ])
  bin.push(light, model)
  sky.mapping = light.mapping = THREE.EquirectangularReflectionMapping
  group.background = sky; group.environment = light; group.environmentIntensity = 0.62
  group.fog = new THREE.Fog(desert ? '#c9c4b8' : '#b4c1cd', 260, desert ? 2600 : 3000)
  const SUN = new THREE.Vector3(0.55, 0.743, 0.38).normalize(), sun = new THREE.DirectionalLight('#fff1dc', 3.3)
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05
  Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, near: 20, far: 420 })
  group.add(sun, sun.target)

  // ---- positions along the road: u in points, lat in metres to the right, h above the road
  const H = (u: number) => { const i = Math.floor(u), f = u - i; return half[wrap(i)] * (1 - f) + half[wrap(i + 1)] * f }
  const P = (u: number, lat: number, h: number, out = new THREE.Vector3()) => {
    const w = H(u)
    return out.set(cubic(p.x, u) + cubic(p.nx, u) * lat, cubic(p.y, u) + h + cubic(slope, u) * Math.max(-w, Math.min(w, lat)), cubic(p.z, u) + cubic(p.nz, u) * lat)
  }

  const near = (() => {
      const cell = 30, map = new Map<string, number[]>()
      for (let i = 0; i < n; i++) { const q = `${Math.floor(p.x[i] / cell)},${Math.floor(p.z[i] / cell)}`; (map.get(q) ?? map.set(q, []).get(q)!).push(i) }
      return (x: number, z: number) => {
        let b = 70, j = -1
        for (let a = -2; a <= 2; a++) for (let c = -2; c <= 2; c++) for (const i of map.get(`${Math.floor(x / cell) + a},${Math.floor(z / cell) + c}`) ?? []) { const d = Math.hypot(p.x[i] - x, p.z[i] - z); if (d < b) { b = d; j = i } }
        return { d: b, i: j, y: j < 0 ? 0 : p.y[j] }
      }
  })()

  // ---- the land, kept under the road where they meet
  const N = place.grid, S = place.size, low = Math.min(...place.h), cell = S / (N - 1)
  const land = keep(new THREE.PlaneGeometry(S, S, N - 1, N - 1)); land.rotateX(-Math.PI / 2)
  const lp = land.attributes.position as THREE.BufferAttribute
  for (let i = 0; i < N * N; i++) {
    let y = (place.h[i] - low) / 10
    const q = near(lp.getX(i), lp.getZ(i))
    if (q.d < 70) { const wide = sv ? Math.max(0, half[q.i] + Math.max(sv.wall[0][q.i], sv.wall[1][q.i]) - 14) : 0, f = Math.min(1, Math.max(0, (q.d - wide - cell * 1.5) / 26)); y = Math.min(y, q.y - 1.4) * (1 - f) + y * f }
    lp.setY(i, y)
  }
  land.computeVertexNormals()
  const ground = (x: number, z: number) => {
    const gx = Math.min(N - 1.001, Math.max(0, (x / S + 0.5) * (N - 1))), gz = Math.min(N - 1.001, Math.max(0, (z / S + 0.5) * (N - 1))), i = Math.floor(gz), j = Math.floor(gx), u = gx - j, v = gz - i, g = (a: number, b: number) => lp.getY(a * N + b)
    return (g(i, j) * (1 - u) + g(i, j + 1) * u) * (1 - v) + (g(i + 1, j) * (1 - u) + g(i + 1, j + 1) * u) * v
  }
  const K = Math.round(Math.sqrt(kinds.length / 4))
  const kind = (x: number, z: number) => { // what the map says is here
    const u = Math.floor((x / S + 0.5) * K), v = Math.floor((z / S + 0.5) * K); if (u < 0 || v < 0 || u >= K || v >= K) return 'open'
    const i = (v * K + u) * 4; return kinds[i + 2] > 120 ? 'water' : kinds[i] > 80 ? 'road' : kinds[i + 1] > 210 ? 'wood' : kinds[i + 1] > 90 ? 'grass' : 'open'
  }
  const TINT = desert ? { water: [38, 82, 104], road: [92, 90, 88], wood: [120, 118, 78], grass: [128, 128, 84], open: [186, 164, 128] } : { water: [36, 66, 84], road: [88, 88, 88], wood: [58, 74, 38], grass: sv ? [104, 124, 52] : [74, 104, 46], open: street ? [128, 126, 120] : sv ? [104, 124, 52] : [94, 110, 62] }
  const cover = keep(draw(K, K, (g) => {
    const d = g.createImageData(K, K)
    for (let v = 0; v < K; v++) for (let u = 0; u < K; u++) { const c = TINT[kind(((u + 0.5) / K - 0.5) * S, ((v + 0.5) / K - 0.5) * S)]; d.data.set([c[0], c[1], c[2], 255], (v * K + u) * 4) }
    g.putImageData(d, 0, 0); g.filter = 'blur(1.2px)'; g.drawImage(g.canvas, 0, 0)
  }))
  cover.wrapS = cover.wrapT = THREE.ClampToEdgeWrapping
  const landMat = keep(new THREE.MeshStandardMaterial({ map: cover, roughness: 0.96 }))
  landMat.onBeforeCompile = (sh) => {
    sh.uniforms.fine = { value: grass }
    sh.vertexShader = 'varying vec2 vG;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvG = position.xz;')
    // Two sizes of the same grass, by brightness only, so the map keeps its colours and no tiling shows.
    sh.fragmentShader = 'varying vec2 vG; uniform sampler2D fine;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      float g1 = dot(texture2D(fine, vG / 5.).rgb, vec3(.33)), g2 = dot(texture2D(fine, vG.yx / 47.).rgb, vec3(.33)), g3 = dot(texture2D(fine, vG / 310.).rgb, vec3(.33));
      diffuseColor.rgb *= (.35 + g1 * 3.6) * (.6 + g2 * 2.2) * (.7 + g3 * 1.7);`)
  }
  const field = new THREE.Mesh(land, landMat); field.receiveShadow = true; group.add(field)
  // Beyond the mapped square the land runs on to the horizon.
  const far = new THREE.Mesh(keep(new THREE.RingGeometry(S * 0.45, 9000, 48).rotateX(-Math.PI / 2)), keep(new THREE.MeshStandardMaterial({ color: desert ? '#a58f6c' : '#56663a', roughness: 1 }))); far.position.y = -3; group.add(far)

  // ---- room beside the road before it meets another part of the track
  const room = [new Float64Array(n), new Float64Array(n)]
  const most = sv ? 76 : street ? 1.9 : 12
  for (let i = 0; i < n; i++) {
    const r = [most, most]
    for (let j = 0; j < n; j += 2) {
      const apart = Math.min(Math.abs(i - j), n - Math.abs(i - j))
      if (apart * ds < 45) continue
      const dx = p.x[j] - p.x[i], dz = p.z[j] - p.z[i], d = Math.hypot(dx, dz)
      if (d > 70) continue
      const s = dx * p.nx[i] + dz * p.nz[i] > 0 ? 1 : 0
      r[s] = Math.min(r[s], Math.max(0.35, d / 2 - half[i] - 0.6))
    }
    // Inside of a tight bend: do not fold the verge over itself.
    let kk = p.k[i]; if (sv) { kk = 0; for (let j = -4; j <= 4; j++) kk += p.k[wrap(i + j)] / 9 }
    const c = 1 / Math.max(1e-6, Math.abs(kk)), s = kk > 0 ? 1 : 0
    r[s] = Math.min(r[s], Math.max(0.35, c * 0.8 - half[i]))
    room[0][i] = sv ? Math.min(r[0], sv.wall[0][i]) : r[0]; room[1][i] = sv ? Math.min(r[1], sv.wall[1][i]) : r[1]
  }
  if (sv) for (const r of room) for (let k = 0; k < 2; k++) { const c = r.slice(); for (let i = 0; i < n; i++) { let a = 0; for (let j = -2; j <= 2; j++) a += c[wrap(i + j)]; r[i] = Math.min(c[i] + 1, a / 5) } }
  else for (const r of room) { const c = r.slice(); for (let i = 0; i < n; i++) { let m = 99; for (let j = -5; j <= 5; j++) m = Math.min(m, c[wrap(i + j)]); r[i] = m }
    const e = r.slice(); for (let i = 0; i < n; i++) { let a = 0; for (let j = -4; j <= 4; j++) a += e[wrap(i + j)]; r[i] = Math.min(e[i] + 0.8, a / 9) } }
  const roomAt = (s: number, u: number) => { const i = Math.floor(u), f = u - i, r = room[s]; return r[wrap(i)] * (1 - f) + r[wrap(i + 1)] * f }

  /** A strip along the road. `cut(u)` lists [lateral, height] across it, `tint` colours each vertex. */
  type Bag = { pos: number[]; col: number[]; uv: number[]; ix: number[] }
  const bag = (): Bag => ({ pos: [], col: [], uv: [], ix: [] }), v0 = new THREE.Vector3()
  const lay = ({ pos, col, uv, ix }: Bag, from: number, to: number, stepU: number, cut: (u: number) => number[][], tint: (u: number, j: number, lat: number) => number[], uvM = 4) => {
    const rows = Math.max(1, Math.round((to - from) / stepU)), base = pos.length / 3; let w = 0
    for (let i = 0; i <= rows; i++) {
      const u = from + ((to - from) * i) / rows, c = cut(u); w = c.length
      c.forEach(([lat, h], j) => {
        P(u, lat, h, v0); pos.push(v0.x, v0.y, v0.z); col.push(...tint(u, j, lat)); uv.push(lat / uvM, (u * ds) / uvM)
        if (i && j) { const q = base + i * w + j; ix.push(q - w - 1, q - 1, q - w, q - w, q - 1, q) }
      })
    }
  }
  const finish = ({ pos, col, uv, ix }: Bag, mat: THREE.Material) => {
    const g = keep(new THREE.BufferGeometry())
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    g.setIndex(ix); g.computeVertexNormals()
    const m = new THREE.Mesh(g, mat); m.receiveShadow = true; group.add(m); return m
  }
  const strip = (from: number, to: number, stepU: number, cut: (u: number) => number[][], tint: (u: number, j: number, lat: number) => number[], mat: THREE.Material, uvM = 4) => { const b = bag(); lay(b, from, to, stepU, cut, tint, uvM); return finish(b, mat) }
  const top = (f: number) => ({ polygonOffset: true, polygonOffsetFactor: -f, polygonOffsetUnits: -f })
  const paper = (o: THREE.MeshStandardMaterialParameters) => keep(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9, ...o }))
  /** Strip whose picture runs along the wall and up it: cut lists [lateral, height, v]. */
  const wall = (spans: [number, number][], cut: (u: number) => number[][], mat: THREE.Material, len: number, stepU = 0.5, shadow = false) => {
    const b = bag(), v = new THREE.Vector3()
    for (const [from, to] of spans) {
      const rows = Math.max(1, Math.round((to - from) / stepU)), base = b.pos.length / 3
      for (let i = 0; i <= rows; i++) { const u = from + ((to - from) * i) / rows, c = cut(u); c.forEach(([lat, h, w], j) => { P(u, lat, h, v); b.pos.push(v.x, v.y, v.z); b.col.push(1, 1, 1); b.uv.push(((u - from) * ds) / len, w); if (i && j) { const q = base + i * c.length + j; b.ix.push(q - c.length - 1, q - 1, q - c.length, q - c.length, q - 1, q) } }) }
    }
    if (!b.ix.length) return null
    const m = finish(b, mat); m.castShadow = shadow; return m
  }

  // ---- road: real asphalt, darker where rubber goes down and before slow corners
  const uOf = (t: number) => (run.start + at(run.s, t)) / ds
  const hard = new Float64Array(n)
  for (let i = 0; i < run.s.length; i++) if (run.brk[i]) for (let j = -3; j <= 3; j++) hard[wrap(Math.round(uOf(i / 10)) + j)] = 1
  const lats = Array.from({ length: 19 }, (_, i) => -1 + i / 9)
  strip(0, n, 0.5, (u) => { const w = H(u); return lats.map((l) => [l * w, 0]) }, (u, j, l) => {
    const off = cubic(p.off, u), a = Math.min(Math.abs(l - off - 0.8), Math.abs(l - off + 0.8)), i = wrap(Math.floor(u))
    const c = 1.12 - (0.42 + hard[i] * 0.22) * Math.exp(-(a * a) / 0.55) - 0.16 * Math.exp(-((l - off) ** 2) / 7) + (rand(Math.floor(u / 9) + (j > 9 ? 500 : 0)) - 0.5) * 0.05
    return [c, c, c * 1.02]
  }, paper({ map: road, normalMap: roadN, normalScale: new THREE.Vector2(0.7, 0.7), roughness: 0.86 }), 5)

  // ---- verge: mown grass, gravel outside the bends, then a bank that meets the land
  const bendy = new Float64Array(n)
  for (let i = 0; i < n; i++) { let a = 0; for (let j = -10; j <= 4; j++) a += p.k[wrap(i + j)]; bendy[i] = a / 15 }
  const vm = paper({ map: street ? road : grass, normalMap: street ? roadN : grassN, roughness: 0.95 })
  if (!street) vm.onBeforeCompile = (sh) => {
    sh.uniforms.stones = { value: gravel }
    sh.fragmentShader = 'uniform sampler2D stones;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
      vec3 turf = texture2D(map, vMapUv).rgb * texture2D(map, vMapUv * .13).g * ${desert ? 'vec3(9., 7., 4.6)' : 'vec3(2.1, 3.7, 1.7)'}; vec3 pit = texture2D(stones, vMapUv * .8).rgb * vec3(1.75, 1.6, 1.32);
      float gv = smoothstep(.35, .65, vColor.r + (texture2D(stones, vMapUv * .3).r - .5) * .35); diffuseColor.rgb = mix(turf, pit, gv) * vColor.g;`).replace('#include <color_fragment>', '')
  }
  if (sv) await (async () => { // the measured ground: a picture of the verge unrolled along the lap says what lies where
    const im = await new THREE.ImageLoader().loadAsync(`/survey/${id}.png`), c = document.createElement('canvas'), bw = im.width / 2
    c.width = im.width; c.height = im.height; const x = c.getContext('2d', { willReadFrequently: true })!; x.drawImage(im, 0, 0)
    const src = x.getImageData(0, 0, im.width, im.height).data, data = new Uint8Array(im.width * im.height * 4)
    for (let i = 0; i < data.length; i++) data[i] = src[i]
    const t = keep(new THREE.DataTexture(data, im.width, im.height)); t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapT = THREE.RepeatWrapping; t.needsUpdate = true
    const mt = paper({ map: grass, normalMap: grassN, roughness: 0.95 })
    mt.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { stones: { value: gravel }, tar: { value: road }, what: { value: t } })
      sh.fragmentShader = 'uniform sampler2D stones, tar, what;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
        float wob = texture2D(stones, vMapUv * .23).r - .5; vec2 k = vec2(texture2D(what, vec2(vColor.r + wob * .0016, vColor.b)).r, texture2D(what, vec2(vColor.r, vColor.b)).g);
        vec3 turf = texture2D(map, vMapUv).rgb * texture2D(map, vMapUv * .13).g * vec3(2.1, 3.7, 1.7), pit = texture2D(stones, vMapUv * .8).rgb * vec3(1.75, 1.6, 1.32), hard = texture2D(tar, vMapUv * .7).rgb * 1.22;
        diffuseColor.rgb = mix(mix(turf, pit, smoothstep(.4, .6, k.r + wob * .2)), hard, smoothstep(.45, .55, k.g)) * vColor.g;`).replace('#include <color_fragment>', '')
    }
    const cols = [0, 0.4, 1.2, 2.5, 4.5, 7, 10, 14, 19, 25, 32, 41, 52, 64, 76]
    for (const s of [0, 1]) {
      const g = s ? 1 : -1, v = new THREE.Vector3(), bank = new Float64Array(n + 1)
      for (let i = 0; i <= n; i++) { P(i, g * (half[wrap(i)] + roomAt(s, i) + 9), 0, v); const q = near(v.x, v.z); bank[i] = q.d < half[wrap(i)] + roomAt(s, i) + 5 ? -3 : Math.max(-4, Math.min(5, ground(v.x, v.z) - v.y - 0.2)) }
      const drop = (u: number) => { const i = Math.floor(u), f = u - i; return sv.drop[s][wrap(i)] * (1 - f) + sv.drop[s][wrap(i + 1)] * f }
      const lift = (u: number) => { const i = Math.min(n - 1, Math.floor(u)); return bank[i] + (bank[i + 1] - bank[i]) * (u - i) }
      strip(0, n + 1e-6, 0.5, (u) => {
        const r = roomAt(s, u), w = H(u), d = drop(u)
        const o = cols.map((q) => { const e = Math.min(q, r); return [g * (w + e), (e ? -0.03 : -0.012) + (d * e) / Math.max(r, 0.5)] })
        return [...o, [g * (w + r + 1), d - 0.04], [g * (w + r + 9), lift(u)]]
      }, (u, j, lat) => { const q = Math.min(sv.reach - 1, Math.max(0.25, Math.abs(lat) - H(u))); return [(s * bw + (q / sv.reach) * bw) / im.width, 0.9 + rand(Math.floor(u / 7) + j * 7) * 0.1, (u + 0.25) / n] }, mt, 3.2)
    }
  })()
  else for (const s of [0, 1]) {
    const g = s ? 1 : -1, v = new THREE.Vector3()
    const bank = new Float64Array(n + 1), reach = new Float64Array(n + 1)
    for (let i = 0; i <= n; i++) {
      const e = H(i) + roomAt(s, i) + 0.5; let L = 4
      if (roomAt(s, i) > most - 1) for (const t of [12, 20, 30]) { P(i, g * (e + t), 0, v); if (near(v.x, v.z).d < e + t - 4) break; L = t }
      reach[i] = L
    }
    for (let k = 0; k < 2; k++) { const c = reach.slice(); for (let i = 0; i <= n; i++) reach[i] = Math.min(c[wrap(i - 1)], c[i], c[wrap(i + 1)]) }
    for (let i = 0; i <= n; i++) { const e = H(i) + roomAt(s, i) + 0.5; P(i, g * (e + reach[i]), 0, v); bank[i] = reach[i] > 8 ? ground(v.x, v.z) - v.y - 0.15 : -3.5 }
    const mix = (a: Float64Array, u: number) => { const i = Math.min(n - 1, Math.floor(u)); return a[i] + (a[i + 1] - a[i]) * (u - i) }
    strip(0, n, 0.5, (u) => { const r = roomAt(s, u), w = H(u), e = w + r + 0.5, L = mix(reach, u), y = mix(bank, u); return [[g * w, -0.015], [g * (w + Math.min(1.5, r * 0.4)), -0.04], [g * (w + r * 0.55), -0.05], [g * (w + r), -0.04], [g * e, -0.04], [g * (e + L * 0.5), y * 0.5], [g * (e + L), y]] }, (u, j) => {
      const light = 0.88 + rand(Math.floor(u / 7) + j * 7) * 0.12
      if (street) { const c = 0.5 * light; return [c, c, c] }
      const out = -g * bendy[wrap(Math.floor(u))]
      return [j === 2 || j === 3 ? Math.max(0, Math.min(1, (out - 0.0035) / 0.003)) : 0, light, 0]
    }, vm, 3.2)
  }

  // ---- white lines
  const white = paper({ roughness: 0.6, ...top(2) })
  for (const s of [-1, 1]) strip(0, n, 0.5, (u) => { const w = H(u); return [[s * (w - 0.22), 0.012], [s * (w - 0.07), 0.012]] }, () => [0.82, 0.82, 0.8], white)

  // ---- kerbs wherever the racing line runs to the edge of a bend
  const need = [new Uint8Array(n), new Uint8Array(n)]
  if (sv) for (const s of [0, 1]) sv.kerb[s].forEach((q, i) => { if (q > 0.4) need[s][i] = 1 })
  else for (let i = 0; i < n; i++) {
    let c = 0; for (let j = -12; j <= 12; j++) c = Math.max(c, Math.abs(p.k[wrap(i + j)]))
    if (c > 1 / 330 && Math.abs(p.off[i]) > half[i] - 2.1) for (let j = -3; j <= 3; j++) need[p.off[i] > 0 ? 1 : 0][wrap(i + j)] = 1
    if (Math.abs(p.k[i]) > 1 / 160) need[p.k[i] > 0 ? 1 : 0][i] = 1
  }
  const kb = bag()
  let kerbs = 0
  for (const s of [0, 1]) {
    const g = s ? 1 : -1, a = need[s]
    let z = a.indexOf(0); if (z < 0) z = 0
    for (let i = 1; i <= n; i++) {
      if (!a[wrap(z + i)]) continue
      let e = i; while (e < n && a[wrap(z + e)]) e++
      if ((e - i) * ds > 9) {
        const from = z + i, to = z + e, stripes = Math.round(((to - from) * ds) / 1.6)
        // Doubled rows make hard edges between red and white blocks.
        const su = (to - from) / stripes
        for (let q = 0; q < stripes; q++) {
          const fade = Math.min(1, (q + 0.5) / 3, (stripes - q - 0.5) / 3), c = q % 2 ? [0.78, 0.77, 0.74] : [0.62, 0.025, 0.02]
          lay(kb, from + q * su, from + (q + 1) * su, su / 2, (u) => { const w = H(u), k = (sv ? Math.max(1, sv.kerb[s][wrap(Math.round(u))] || 1) : 1.3) / 1.3; return [[g * (w - 0.04), 0.014], [g * (w + 0.35 * k), 0.075 * fade + 0.01], [g * (w + 0.95 * k), 0.11 * fade + 0.01], [g * (w + 1.3 * k), -0.03]] }, () => c)
        }
        kerbs++
      }
      i = e
    }
  }

  finish(kb, paper({ roughness: 0.55, ...top(3) }))

  // ---- barriers: steel rail or concrete, sponsor boards by the corners, tyres outside the bends
  const mark = [new Uint8Array(n), new Uint8Array(n)] // 1 = tyre wall
  for (let i = 0; i < n; i++) for (const s of [0, 1]) if (sv ? sv.kind[s][i] === 2 : !street && (s ? -1 : 1) * bendy[i] > 0.0045 && roomAt(s, i) > 6) mark[s][i] = 1
  const spansOf = (f: (i: number) => boolean, min: number) => {
    const out: [number, number][] = []; let z = 0; while (z < n && f(z)) z++
    for (let i = 1; i <= n; i++) if (f(wrap(z + i))) { let e = i; while (e < n && f(wrap(z + e))) e++; if ((e - i) * ds > min) out.push([z + i, z + e]); i = e }
    return out.map(([a, b]) => (a >= n ? [a - n, b - n] : [a, b]) as [number, number])
  }
  const rail = keep(draw(256, 128, (g) => {
    g.fillStyle = '#6f7478'; g.fillRect(0, 0, 256, 128)
    for (let r = 0; r < 3; r++) { const y = 4 + r * 41, q = g.createLinearGradient(0, y, 0, y + 38); [['0', '#8f9599'], ['.18', '#d2d6d8'], ['.36', '#8b9195'], ['.5', '#5b6064'], ['.64', '#8b9195'], ['.82', '#cfd3d5'], ['1', '#6e7377']].forEach(([a, c]) => q.addColorStop(+a, c)); g.fillStyle = q; g.fillRect(0, y, 256, 38); g.fillStyle = '#2c2f31'; g.fillRect(0, y + 38, 256, 3) }
    g.fillStyle = '#0004'; g.fillRect(0, 0, 5, 128); g.fillStyle = '#3a3d3f'; for (let r = 0; r < 3; r++) for (const x of [14, 26]) { g.beginPath(); g.arc(x, 23 + r * 41, 2.4, 0, 7); g.fill() }
  }))
  const railM = keep(new THREE.MeshStandardMaterial({ map: rail, roughness: 0.42, metalness: 0.55, side: THREE.DoubleSide })), slabM = keep(new THREE.MeshStandardMaterial({ map: concrete, roughness: 0.9, side: THREE.DoubleSide }))
  const ads = keep(draw(2048, 128, (g) => {
    const list: [string, string, string][] = [['APEX', '#e8200f', '#fff'], ['LIGHTS OUT', '#f4f2ec', '#111'], ['BOX BOX', '#0b0c0d', '#ffd012'], ['APEX', '#111416', '#ff3120'], ['PURPLE SECTOR', '#5b2bd6', '#fff'], ['FULL SEND', '#0a63d8', '#fff'], ['LATE BRAKER', '#f4f2ec', '#d0170b'], ['SLIPSTREAM', '#087a5c', '#fff']]
    list.forEach(([t, bg, fg], i) => { g.fillStyle = bg; g.fillRect(i * 256, 0, 256, 128); g.fillStyle = '#0003'; g.fillRect(i * 256, 0, 3, 128); g.fillStyle = fg; g.font = 'italic 900 60px "Archivo Variable", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.save(); g.translate(i * 256 + 128, 68); g.scale(Math.min(1, 225 / g.measureText(t).width), 1); g.fillText(t, 0, 0); g.restore() })
  }))
  const adsM = keep(new THREE.MeshStandardMaterial({ map: ads, roughness: 0.6, side: THREE.DoubleSide }))
  const tyres = keep(draw(128, 128, (g) => {
    g.fillStyle = '#0a0a0b'; g.fillRect(0, 0, 128, 128)
    for (let c = 0; c < 2; c++) for (let r = 0; r < 4; r++) { const q = g.createLinearGradient(c * 64, 0, c * 64 + 64, 0); q.addColorStop(0, '#0c0c0d'); q.addColorStop(0.45, '#3c3d3f'); q.addColorStop(1, '#0c0c0d'); g.fillStyle = q; g.beginPath(); g.roundRect(c * 64 + 2, r * 32 + 2, 60, 28, 9); g.fill() }
    g.fillStyle = '#d8d6d0'; g.fillRect(0, 34, 64, 28); g.fillStyle = '#b8130a'; g.fillRect(64, 34, 64, 28); g.fillStyle = '#0003'; g.fillRect(0, 54, 128, 8)
  }))
  const tyreM = keep(new THREE.MeshStandardMaterial({ map: tyres, roughness: 0.92, side: THREE.DoubleSide }))
  const mesh = keep(draw(64, 64, (g) => { g.clearRect(0, 0, 64, 64); g.strokeStyle = '#c4cacd'; g.lineWidth = 2.4; g.beginPath(); for (const o of [-64, -32, 0, 32, 64]) { g.moveTo(o, 0); g.lineTo(o + 64, 64); g.moveTo(o + 64, 0); g.lineTo(o, 64) } g.stroke() }))
  const wireM = keep(new THREE.MeshStandardMaterial({ map: mesh, transparent: true, opacity: 0.62, depthWrite: false, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.4 }))
  const posts: THREE.Matrix4[] = [], v = new THREE.Vector3()
  for (const s of [0, 1]) {
    const g = s ? 1 : -1, edge = (u: number) => H(u) + roomAt(s, u), low = (u: number) => { if (!sv) return 0; const i = Math.floor(u), f = u - i; return sv.drop[s][wrap(i)] * (1 - f) + sv.drop[s][wrap(i + 1)] * f }, all: [number, number][] = [[0, n]]
    // Boards line the straights in blocks; the rest shows bare rail or concrete.
    const board = (i: number) => rand(Math.floor((i * ds) / (street ? 128 : 192)) + s * 77) > (sv ? 0.72 : street ? 0.35 : 0.5) && !mark[s][i]
    const slab = (i: number) => street || (sv ? sv.kind[s][i] === 1 : false), up = (c: (u: number) => number[][]) => (u: number) => { const d = low(u); return c(u).map(([a, h, w]) => [a, h + d, w]) }
    for (const c of [true, false]) wall(spansOf((i) => !board(i) && slab(i) === c, 0), up((u) => { const r = edge(u); return [[g * r, -0.3, 0], [g * r, 1.02, 1]] }), c ? slabM : railM, 4, 0.5, true)
    wall(spansOf(board, 0), up((u) => { const r = edge(u); return [[g * r, -0.1, 0], [g * r, 1.08, 1]] }), adsM, s ? -32 : 32, 0.5, true)
    wall(all, up((u) => { const r = edge(u); return [[g * r, 1.05, 0], [g * (r + 0.4), 1.05, 0.1], [g * (r + 0.4), -1, 0.4]] }), slabM, 4)
    const net = (i: number) => !sv || !!sv.wire[s][wrap(i)]
    wall(sv ? spansOf(net, 0) : all, up((u) => { const r = edge(u) + 0.3; return [[g * r, 1.05, 0], [g * r, 3.3, 11], [g * (r - 0.45), 3.8, 14]] }), wireM, 0.2)
    wall(spansOf((i) => !!mark[s][i], sv ? 0 : 20), up((u) => { const r = edge(u); return [[g * (r - 1.1), -0.05, 0], [g * (r - 1.1), 1.1, 1], [g * (r - 0.05), 1.1, 0.9]] }), tyreM, 1.3, 0.5, true)
    for (let u = 0; u < n; u += 4 / ds) { if (!net(Math.floor(u))) continue; P(u, g * (edge(u) + 0.34), 2.1 + low(u), v); posts.push(new THREE.Matrix4().makeTranslation(v.x, v.y, v.z)) }
  }
  const post = keep(new THREE.InstancedMesh(keep(new THREE.BoxGeometry(0.09, 3.4, 0.09)), keep(new THREE.MeshStandardMaterial({ color: '#7f8589', roughness: 0.5, metalness: 0.6 })), posts.length)); posts.forEach((m, i) => post.setMatrixAt(i, m)); group.add(post)

  // ---- the real buildings, with windows. Long ones along a permanent circuit are its stands and pits.
  const wish: [number, number, number][] = [], inner = p.k.reduce((a, b) => a + b, 0) > 0 ? 1 : 0, S0 = run.start / ds
  const role = (r: THREE.Vector2[]) => {
    if (street) return 'house'
    let lo = Infinity, hi = -Infinity, first = -1, lat = 0, c = 0
    for (const q of r) { const t = near(q.x, q.y); if (t.i < 0 || t.d > 62) continue; if (first < 0) first = t.i; const i = first + ((((t.i - first + n / 2) % n) + n) % n) - n / 2; lo = Math.min(lo, i); hi = Math.max(hi, i); lat += (q.x - p.x[t.i]) * p.nx[t.i] + (q.y - p.z[t.i]) * p.nz[t.i]; c++ }
    if (c < r.length / 2 || (hi - lo) * ds < 40) return 'house'
    const s = lat > 0 ? 1 : 0, off = ((((((lo + hi) / 2 - S0) % n) + n * 1.5) % n) - n / 2) * ds
    if (s === inner && Math.abs(off) < 320) return 'pit'
    wish.push([lo, hi, s]); return 'stand'
  }
  // Measured stands and pits replace whatever the map has in the same spot.
  const boxes = sv ? [...sv.stands.filter((q) => !(q[6] - q[5] < 4 && q[2] < 9)), ...sv.pits] : []
  const inBox = (x: number, z: number, m: number) => boxes.some(([bx, bz, l, d, a]) => { const c = Math.cos(a), e = Math.sin(a), q = x - bx, w = z - bz; return Math.abs(q * c + w * e) < l + m && Math.abs(w * c - q * e) < d + m })
  const rings = place.buildings.map((b, i) => { const r: THREE.Vector2[] = []; for (let j = 2; j < b.length; j += 2) r.push(new THREE.Vector2(b[j] / 2, b[j + 1] / 2)); if (THREE.ShapeUtils.area(r) < 0) r.reverse(); return { r, y: b[1] / 10, h: Math.max(3, b[0] / 2), i, role: role(r) } })
    .filter(({ r, role }) => { if (role === 'stand' || (sv && role === 'pit')) return false; if (sv && (r.some((q) => inBox(q.x, q.y, 3)) || boxes.some((b) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i].y > b[1] !== r[j].y > b[1] && b[0] < ((r[j].x - r[i].x) * (b[1] - r[i].y)) / (r[j].y - r[i].y) + r[i].x) c = !c; return c }))) return false; for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length], m = Math.ceil(a.distanceTo(b) / 5) || 1; for (let q = 0; q < m; q++) { const c = near(a.x + ((b.x - a.x) * q) / m, a.y + ((b.y - a.y) * q) / m); if (c.i >= 0 && c.d < half[c.i] + (sv ? Math.max(sv.wall[0][c.i], sv.wall[1][c.i]) + 4 : street ? 2.9 : 9)) return false } } return true })
  const taken = new Set<string>(); rings.forEach(({ r }) => r.forEach((q) => taken.add(`${Math.round(q.x / 12)},${Math.round(q.y / 12)}`)))
  const front = keep(draw(512, 512, (g) => {
    g.fillStyle = '#d9d5cc'; g.fillRect(0, 0, 512, 512)
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const a = x * 128, b = y * 128, k = rand(x * 7 + y * 31), q = g.createLinearGradient(a, b, a + 90, b + 128)
      q.addColorStop(0, k > 0.6 ? '#7f95a5' : '#4a5966'); q.addColorStop(1, '#1f282f'); g.fillStyle = '#a9a59c'; g.fillRect(a + 16, b + 22, 96, 78); g.fillStyle = q; g.fillRect(a + 21, b + 27, 86, 68); g.fillStyle = '#d0ccc3'; g.fillRect(a + 62, b + 27, 4, 68); g.fillStyle = '#0002'; g.fillRect(a, b + 120, 128, 5)
    }
  }))
  const garage = keep(draw(256, 256, (g) => {
    g.fillStyle = '#e4e5e4'; g.fillRect(0, 0, 256, 256); g.fillStyle = '#15181a'; g.fillRect(14, 142, 228, 114); g.fillStyle = '#c9281a'; g.fillRect(0, 122, 256, 14)
    for (let i = 0; i < 4; i++) { const q = g.createLinearGradient(0, 24, 40, 112); q.addColorStop(0, '#86a0b1'); q.addColorStop(1, '#26333c'); g.fillStyle = q; g.fillRect(4 + i * 63, 26, 59, 84) }
    g.fillStyle = '#e4e5e4'; g.fillRect(0, 66, 256, 6); g.fillStyle = '#ffffff55'; g.fillRect(40, 150, 176, 5)
  }))
  const wb = { pos: [] as number[], uv: [] as number[], col: [] as number[] }, pt = { pos: [] as number[], uv: [] as number[], col: [] as number[] }, rb = { pos: [] as number[], col: [] as number[] }
  rings.forEach(({ r, y, h: h0, i, role }) => {
    const pits = role === 'pit', h = pits ? Math.max(9, Math.min(14, h0)) : h0, to = pits ? pt : wb, c = pits ? new THREE.Color('#ffffff') : new THREE.Color().setHSL(0.07 + rand(i) * 0.05, 0.05 + rand(i + 3) * 0.16, 0.5 + rand(i + 5) * 0.32), y0 = Math.min(y, ...r.map((q) => ground(q.x, q.y))) - 2, y1 = y + h
    let run = 0
    r.forEach((a, j) => { const b = r[(j + 1) % r.length], l = a.distanceTo(b), e = run + l; for (const [q, yy, s] of [[a, y0, run], [a, y1, run], [b, y0, e], [b, y0, e], [a, y1, run], [b, y1, e]] as [THREE.Vector2, number, number][]) { to.pos.push(q.x, yy, q.y); to.uv.push(s / (pits ? 7 : 14), (yy - y) / (pits ? h : 13)); to.col.push(c.r, c.g, c.b) } run = e })
    const t = 0.34 + rand(i + 8) * 0.22; for (const f of THREE.ShapeUtils.triangulateShape(r, [])) for (const j of [f[0], f[2], f[1]]) { rb.pos.push(r[j].x, y1, r[j].y); rb.col.push(t, t, t * 0.98) }
  })
  const solid3 = (b: { pos: number[]; col: number[]; uv?: number[] }, m: THREE.Material) => { if (!b.pos.length) return; const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3)); if (b.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2)); g.computeVertexNormals(); const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; group.add(o) }
  solid3(wb, paper({ map: front, roughness: 0.75 })); solid3(pt, paper({ map: garage, roughness: 0.5 })); solid3(rb, paper({ roughness: 0.95 }))

  // ---- grandstands where there is open ground: at the start and outside the big stops
  const stands: [number, number, number][] = [], busy = [new Uint8Array(n), new Uint8Array(n)]
  const free = (s: number, i: number) => { const e = H(i) + roomAt(s, i); if (roomAt(s, i) < (street ? 1.2 : 8)) return false; for (const t of [6, 14, 24, 32]) { P(i, (s ? 1 : -1) * (e + t), 0, v); if (near(v.x, v.z).d < e + t - 3 || taken.has(`${Math.round(v.x / 12)},${Math.round(v.z / 12)}`) || kind(v.x, v.z) === 'water') return false } return true }
  const stand = (from: number, to: number, s: number) => { let a = -1; for (let i = Math.round(from); i <= to + 1; i++) { const ok = i <= to && free(s, wrap(i)) && !busy[s][wrap(i)]; if (ok && a < 0) a = i; if (!ok && a >= 0) { if ((i - a) * ds > 28) { stands.push([a, i - 1, s]); for (let j = a - 2; j < i + 2; j++) busy[s][wrap(j)] = 1 } a = -1 } } }
  if (!sv) for (const [a, b, s] of wish) stand(a, b, s)
  if (!sv) for (const s of [0, 1]) stand(S0 - 190 / ds, S0 + 110 / ds, s)
  if (!sv) for (let i = 5; i < run.v.length - 25; i++) if (run.brk[i] && !run.brk[i - 1] && Math.min(...run.v.slice(i, i + 28)) < run.v[i] - 55) { const u = uOf(i / 10) + 60 / ds; let c = 0; for (let j = 0; j < 50; j++) if (Math.abs(p.k[wrap(Math.round(u) + j)]) > Math.abs(c)) c = p.k[wrap(Math.round(u) + j)]; const s = c > 0 ? 0 : 1; stand(u - 10 / ds, u + 130 / ds, s) }
  const crowd = keep(draw(1024, 512, (g) => {
    g.fillStyle = '#4b4f53'; g.fillRect(0, 0, 1024, 512); const shirt = ['#d0170b', '#ff7a00', '#f2f0ea', '#1c3fae', '#15171a', '#00a88f', '#e8c21a', '#8b9096', '#b8c2cc', '#0b5a4c']
    for (let r = 0; r < 16; r++) { g.fillStyle = '#0005'; g.fillRect(0, r * 32 + 27, 1024, 5); for (let x = 0; x < 78; x++) { if (Math.random() < 0.14) continue; const a = x * 13.1 + Math.random() * 4, y = r * 32 + 5 + Math.random() * 3; g.fillStyle = shirt[(Math.random() * shirt.length) | 0]; g.beginPath(); g.roundRect(a, y + 8, 10, 15, 3); g.fill(); g.fillStyle = ['#e0b08c', '#b37a54', '#7a4b30', '#f0c9a8'][(Math.random() * 4) | 0]; g.beginPath(); g.arc(a + 5, y + 5, 4, 0, 7); g.fill() } }
  }))
  const crowdM = keep(new THREE.MeshStandardMaterial({ map: crowd, roughness: 0.95, side: THREE.DoubleSide })), dark = keep(new THREE.MeshStandardMaterial({ color: '#3c4145', roughness: 0.7, metalness: 0.3, side: THREE.DoubleSide })), roofM = keep(new THREE.MeshStandardMaterial({ color: '#dfe2e3', roughness: 0.5, side: THREE.DoubleSide }))
  for (const s of [0, 1]) {
    const g = s ? 1 : -1, list = stands.filter((q) => q[2] === s).map(([a, b]) => [a, b] as [number, number]), e = (u: number) => H(u) + roomAt(s, u) + 5
    wall(list, (u) => { const r = e(u); return [[g * r, -3, 0], [g * r, 1.9, 1]] }, dark, 4, 1, true)
    wall(list, (u) => { const r = e(u), o: number[][] = []; for (let k = 0; k <= 16; k++) { o.push([g * (r + k * 0.95), 1.9 + k * 0.56, k / 16]); if (k < 16) o.push([g * (r + (k + 1) * 0.95), 1.9 + k * 0.56, (k + 0.16) / 16]) } return o }, crowdM, 13.5, 1, true)
    wall(list, (u) => { const r = e(u); return [[g * (r + 15.4), 14.8, 0], [g * (r + 15.4), -5, 1]] }, dark, 4, 1, true)
    wall(list, (u) => { const r = e(u); return [[g * (r + 2.5), 15.4, 0], [g * (r + 15.8), 14.6, 1], [g * (r + 15.8), 14.2, 1], [g * (r + 2.5), 15, 0]] }, roofM, 4, 1, true)
    for (const [a, b] of list) for (let u = a; u <= b; u += 9 / ds) { const o = new THREE.Mesh(keep(new THREE.BoxGeometry(0.25, 13.5, 0.25)), dark); P(u, g * (e(u) + 9), 8.2, o.position); group.add(o) }
  }

  if (sv) {
    const kit = { group, keep, near, ground, P, H, roomAt, ds, n, wrap, half }
    seating(kit, boxes.slice(0, boxes.length - sv.pits.length), { crowd: crowdM, dark, roof: roofM })
    sv.pits.forEach((b) => pitBuilding(kit, b, { front: keep(new THREE.MeshStandardMaterial({ map: garage, roughness: 0.5 })), roof: roofM, dark, road }))
    sv.bank.forEach((rows) => { oval(kit, rows, concrete); rows.forEach((q) => { for (let f = 0; f <= 1; f += 0.25) { const x = q[0] + (q[3] - q[0]) * f, z = q[1] + (q[4] - q[1]) * f; for (const [a, b] of [[0, 0], [7, 0], [-7, 0], [0, 7], [0, -7]]) taken.add(`${Math.round((x + a) / 12)},${Math.round((z + b) / 12)}`) } }) })
    bridges(kit, sv.over, { dark, roof: roofM, ads: adsM })
  }

  // ---- trees, thick beside the road where the map has woods, scattered elsewhere
  const kindsOf: THREE.Matrix4[][] = [[], [], [], []], q4 = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3()
  const plant = (x: number, z: number, i: number) => {
    const t = near(x, z)
    if (sv) { if (inBox(x, z, 5)) return; if (t.i >= 0) { const s = (x - p.x[t.i]) * p.nx[t.i] + (z - p.z[t.i]) * p.nz[t.i] > 0 ? 1 : 0; if (t.d < half[t.i] + Math.max(sv.wall[s][t.i] + 4, Math.min(45, sv.tree[s][t.i]))) return } }
    else if (t.i >= 0 && t.d < H(t.i) + (street ? 7 : 22)) return
    if (t.i >= 0 && t.d < H(t.i) + 48 && (busy[0][t.i] || busy[1][t.i])) return
    if (taken.has(`${Math.round(x / 12)},${Math.round(z / 12)}`)) return
    const broad = desert || street || rand(Math.floor(x / 90) * 13 + Math.floor(z / 90) * 7) > 0.42, h = (broad ? 9 : 14) * (0.7 + rand(i + 4) * 0.75) * (desert ? 0.6 : 1)
    kindsOf[(broad ? 2 : 0) + (rand(i + 1) > 0.5 ? 1 : 0)].push(new THREE.Matrix4().compose(new THREE.Vector3(x, ground(x, z) - 0.3, z), q4.setFromAxisAngle(UP, rand(i + 2) * 6.3).clone(), sc.set(h * 1.02, h, h * 1.02).clone()))
  }
  for (let i = 0, c = 0; i < 60000 && c < (sv ? 12000 : 9000); i++) { // near the road
    const u = rand(i * 3 + 1) * n, lat = (rand(i * 3 + 2) > 0.5 ? 1 : -1) * (H(u) + (sv ? 6 + rand(i * 3 + 3) ** 2 * 150 : 16 + rand(i * 3 + 3) ** 1.6 * 190)); P(u, lat, 0, v)
    const w = kind(v.x, v.z), odds = w === 'wood' ? 1 : w === 'grass' ? (sv ? 0.75 : 0.1) : w === 'open' ? sv ? 0.75 : (street ? 0.05 : desert ? 0.012 : 0.09) : 0
    if (rand(i + 0.5) < odds) { plant(v.x, v.z, i); c++ }
  }
  for (let i = 0, c = 0; i < 40000 && c < 7000; i++) { const x = (rand(i * 2 + 0.3) - 0.5) * S, z = (rand(i * 2 + 1.3) - 0.5) * S, w = kind(x, z); if (w === 'wood' || (w === 'grass' && rand(i) < 0.04)) { plant(x, z, i); c++ } }
  const leafM = keep(new THREE.MeshLambertMaterial({ map: leaves, alphaTest: 0.3, alphaToCoverage: true, side: THREE.DoubleSide }))
  leafM.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;') }
  kindsOf.forEach((list, a) => {
    if (!list.length) return
    const pos: number[] = [], uv: number[] = [], nor: number[] = [], ix: number[] = []
    for (let k = 0; k < 3; k++) { const c = Math.cos((k * Math.PI) / 3) / 2, d = Math.sin((k * Math.PI) / 3) / 2, b = k * 4; for (const [s, y] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) { pos.push(c * s, y, d * s); uv.push((a + (s + 1) / 2) / 4, y); nor.push(c * s * 0.9, 0.75, d * s * 0.9) } ix.push(b, b + 1, b + 2, b, b + 2, b + 3) }
    const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(ix)
    const m = keep(new THREE.InstancedMesh(g, leafM, list.length)), c = new THREE.Color(); list.forEach((t, i) => { m.setMatrixAt(i, t); const b = 0.8 + rand(i + a * 99) * 0.5; m.setColorAt(i, c.setRGB(b * (0.8 + rand(i + 9) * 0.2), b, b * 0.72)) }); m.castShadow = true; m.frustumCulled = false; group.add(m)
  })

  // ---- start line, grid boxes and gantry
  const pb = bag(), s0 = run.start / ds, m = (x: number) => x / ds
  for (let i = 0; i < 3; i++) for (let j = 0; j < 20; j++) {
    const w = H(s0), l = -w + (j / 20) * 2 * w, c = (i + j) % 2 ? 0.9 : 0.04
    lay(pb, s0 + m(i * 0.65), s0 + m((i + 1) * 0.65), 1, () => [[l, 0.013], [l + (2 * w) / 20, 0.013]], () => [c, c, c])
  }
  for (let i = 0; i < 22; i++) {
    const u = s0 - m(9 + i * 8), side = i % 2 ? 1 : -1, l = side * H(u) * 0.45
    const box = (a: number, b: number, c: number, d: number) => lay(pb, u - m(b), u - m(a), 1, () => [[c, 0.013], [d, 0.013]], () => [0.85, 0.85, 0.82])
    box(0, 0.18, l - 1.25, l + 1.25); box(0, 1.8, l - 1.25, l - 1.1); box(0, 1.8, l + 1.1, l + 1.25)
  }
  finish(pb, white)
  const solid = keep(new THREE.MeshStandardMaterial({ color: '#23272a', roughness: 0.5, metalness: 0.5 })), red = keep(new THREE.MeshStandardMaterial({ color: '#d01b0c', roughness: 0.5 }))
  const face = (o: THREE.Object3D, u: number) => { const a = P(u - 0.5, 0, 0), b = P(u + 0.5, 0, 0); o.rotation.y = Math.atan2(b.x - a.x, b.z - a.z) }
  const gate = new THREE.Group(), rs = H(s0) + roomAt(0, s0) + 0.9, rr = H(s0) + roomAt(1, s0) + 0.9
  const block = (w: number, h: number, d: number, x: number, y: number, mt: THREE.Material, z = 0) => { const q = new THREE.Mesh(keep(new THREE.BoxGeometry(w, h, d)), mt); q.position.set(x, y, z); q.castShadow = true; gate.add(q) }
  // The group faces along the road, so its x axis points left.
  block(0.5, 9, 0.5, rs, 4, solid); block(0.5, 9, 0.5, -rr, 4, solid); block(rs + rr + 0.5, 1.6, 0.7, (rs - rr) / 2, 7.6, solid); block(rs + rr, 0.22, 0.75, (rs - rr) / 2, 6.7, red)
  const lampM = keep(new THREE.MeshBasicMaterial({ color: '#26e06a' })); for (let i = -2; i <= 2; i++) { block(0.62, 1.3, 0.3, i * 0.85, 5.7, solid, -0.3); for (const y of [5.4, 5.95]) { const q = new THREE.Mesh(keep(new THREE.CircleGeometry(0.17, 18).rotateY(Math.PI)), lampM); q.position.set(i * 0.85, y, -0.47); gate.add(q) } }
  P(s0, 0, 0, gate.position); face(gate, s0); group.add(gate)

  // ---- 150, 100 and 50 m boards before each heavy braking zone
  const board = (text: string) => {
    const c = document.createElement('canvas'); c.width = 128; c.height = 96
    const g = c.getContext('2d')!; g.fillStyle = '#f1efe9'; g.fillRect(0, 0, 128, 96); g.fillStyle = '#111'; g.font = '800 62px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 64, 52)
    const t = keep(new THREE.CanvasTexture(c)); t.colorSpace = THREE.SRGBColorSpace
    return keep(new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide }))
  }
  const signs = Object.fromEntries(['150', '100', '50'].map((t) => [t, board(t)])), plate = keep(new THREE.PlaneGeometry(1.7, 1.25))
  for (let i = 5; i < run.v.length - 25; i++) {
    if (!(run.brk[i] && !run.brk[i - 1]) || run.v[i] < 190 || Math.min(...run.v.slice(i, i + 25)) > run.v[i] - 70) continue
    const u = uOf(i / 10); let kk = 0; for (let j = 5; j < 45; j++) if (Math.abs(p.k[wrap(Math.round(u) + j)]) > Math.abs(kk)) kk = p.k[wrap(Math.round(u) + j)]
    const s = kk > 0 ? 0 : 1, g = s ? 1 : -1
    ;['150', '100', '50'].forEach((t, q) => {
      const w = u + m(20 + q * 50 - 50), o = new THREE.Mesh(plate, signs[t])
      P(w, g * (H(w) + Math.min(sv ? 3.4 : 99, roomAt(s, w)) + 0.1), 1.9, o.position); face(o, w); o.rotation.y += Math.PI; group.add(o)
    })
  }

  // ---- racing line, coloured by what the driver is doing
  const doing = new Float32Array(n * 3)
  for (let i = 0, q = 0; i < run.s.length; i++) {
    const c = run.brk[i] ? [1, 0.12, 0.06] : run.thr[i] > 95 ? [0.92, 0.95, 0.93] : [1, 0.68, 0.1]
    const to = Math.floor((run.start + run.s[i]) / ds); if (!i) q = to
    for (; q <= to; q++) doing.set(c, wrap(q) * 3)
  }
  const line = strip(0, n, 0.5, (u) => { const o = cubic(p.off, u); return [[o - 0.06, 0.02], [o + 0.06, 0.02]] }, (u) => { const i = wrap(Math.floor(u)) * 3; return [doing[i], doing[i + 1], doing[i + 2]] },
    keep(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.42, side: THREE.DoubleSide, ...top(4) })))
  line.receiveShadow = false

  // ---- car
  group.add(model.car)
  const { here, update } = makeDriver({
    run, model, sun, SUN, uOf, ds, lineAt: (u, h, out) => P(u, cubic(p.off, u), h, out), bend: (u) => cubic(p.lk, u), slope: (u) => cubic(slope, u),
    // Raised trackside posts about every 200 m, on the outside, each following the car past.
    post: (u, out) => { const k = Math.floor((u * ds) / 200), q = ((k + 0.6) * 200) / ds, s = p.k[wrap(Math.round(q))] > 0 ? 0 : 1; P(q, (s ? 1 : -1) * (H(q) + Math.min(22, roomAt(s, q)) + 3), 9, out); return k },
  })

  return {
    group, run, real, measured: !!sv, exact: false, path: p, line, kerbs, here, update,
    dispose() { bin.forEach((x) => x.dispose()) },
  }
}
export type LapWorld = Awaited<ReturnType<typeof makeLapWorld>>
