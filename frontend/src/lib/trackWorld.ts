import * as THREE from 'three'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'
import { anyCar } from './anyCar'
import { crowdPicture, draw, grove, housePicture, railPicture, rand, roofPicture, tyrePicture, wirePicture, wornPicture } from './drawn'
import { cubic, makeDriver } from './driver'
import { CAR, LapFile, Path, RealLap, Run, simulate } from './lap'
import type { LapWorld } from './lapWorld'
import { matte } from './matte'

/** What backend/scripts/measure_tracks.py wrote down about a circuit. Distances in metres; `s` runs along the base line, one point per metre. */
type Head = {
  step: number; x: number[]; y: number[]; z: number[]; reach: number[][]
  ribbon: { span: number; across: number; along: number }
  line: { step: number; x: number[]; y: number[]; z: number[]; slope: number[]; gate: number; start: number; s: number[] | null }
  land: { x: number; z: number; q: number; y: number }
  /** Surface (0 hard, 1 grass, 2 gravel, 3 water, 4 kerb, 5 paint, 6 barrier, 7 building), then red, green, blue. */
  palette: number[][]
  /** Average colour of the trees here. */
  leaf: number[]
  /** Colour, then along, left edge and right edge of each painted line. */
  paint: [number, number[], number[], number[]][]
  /** Start, length, rows, left edge, right edge, seven heights across in mm, and four lanes of [starts, colours]. */
  kerbs: [number, number, number[], number[], number[], number[][], [number[], number[]][]][]
  /** Rail, tyres, foam, wall or fence; side; first metre; rows; front; back; top; foot; colour starts; colours. */
  walls: [number, number, number, number[], number[], number[], number[], number, number[], number[]][]
  /** Plain, seats, vehicle or building; stands on the ground; metres of road covered; top and side colour; base; slope; middle; outlines; height at each corner of a curved roof. */
  slabs: [number, number, number, number, number, number, [number, number], [number, number, number], number[][], 0 | number[][]][]
  posts: [number, number, number, number][]
  arrays: Record<string, [string, number[], number]>
}

const KIND = { uint8: Uint8Array, int16: Int16Array }
async function open(id: string) {
  const r = await fetch(`/survey/${id}.bin`); if (!r.ok || !r.body) throw new Error('no survey')
  const all = await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(), n = new DataView(all).getUint32(0, true)
  const head: Head = JSON.parse(new TextDecoder().decode(new Uint8Array(all, 4, n)))
  const get = (k: string) => { const [t, shape, o] = head.arrays[k]; return new KIND[t as 'uint8'](all, 4 + n + o, shape.reduce((a, b) => a * b, 1)) }
  /** Rows are stored as the change from the row before. */
  const summed = (k: string) => { const a = get(k), w = head.arrays[k][1][1]; for (let i = w; i < a.length; i++) a[i] += a[i - w]; return a }
  return { head, what: get('what'), rise: summed('rise'), land: summed('land'), cover: get('cover'), inside: get('inside'), trees: get('trees'), shape: (k: string) => head.arrays[k][1] }
}

/** The circuit rebuilt from measurements: the same ground, kerbs, lines, barriers and buildings in the same places, with our own simple surfaces. */
export async function makeTrackWorld(id: string, file: LapFile, street: boolean, lite: boolean): Promise<LapWorld> {
  const group = new THREE.Scene(), bin: { dispose(): void }[] = [], keep = <T extends { dispose(): void }>(x: T) => (bin.push(x), x)
  const tl = new THREE.TextureLoader()
  const pic = async (f: string, colour = true) => { const t = keep(await tl.loadAsync(`/world/${f}.webp`)); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = lite ? 4 : 12; if (colour) t.colorSpace = THREE.SRGBColorSpace; return t }
  const [data, road, roadN, grass, gravel, leaves, sky, light, model] = await Promise.all([
    open(id), pic('asphalt_diff'), pic('asphalt_nor', false), pic('grass_diff'), pic('gravel_diff'), pic('trees'), pic('sky'), new HDRLoader().loadAsync('/world/sky.hdr'), anyCar(id, file.lap),
  ])
  bin.push(light, model)
  const { head: h, what, rise } = data, pal = h.palette, cool = (c: number[]) => c[0] === 0 && Math.max(c[1], c[2], c[3]) - Math.min(c[1], c[2], c[3]) < 14 ? [0.965, 1, 1.07] : [1, 1, 1], tone = pal.map((c) => { const k = cool(c); return new THREE.Color().setRGB((c[1] / 255) * k[0], (c[2] / 255) * k[1], (c[3] / 255) * k[2], THREE.SRGBColorSpace) }) // plain tarmac mirrors a little of the sky
  sky.mapping = light.mapping = THREE.EquirectangularReflectionMapping
  group.background = sky; group.environment = light; group.environmentIntensity = 0.62
  group.fog = new THREE.Fog('#b4c1cd', 300, 3000)
  const SUN = new THREE.Vector3(0.55, 0.743, 0.38).normalize(), sun = new THREE.DirectionalLight('#fff1dc', 3.3)
  sun.castShadow = true; sun.shadow.mapSize.setScalar(lite ? 1024 : 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05
  Object.assign(sun.shadow.camera, { left: -75, right: 75, top: 75, bottom: -75, near: 20, far: 420 })
  group.add(sun, sun.target)

  // ---- the base line everything was measured from
  const N = h.x.length, SPAN = h.ribbon.span, [R, W] = data.shape('rise'), rowM = 2, mid = (W - 1) / 2, wrapN = (i: number) => ((i % N) + N) % N
  const nx = new Float64Array(N), nz = new Float64Array(N)
  for (let i = 0; i < N; i++) { const a = wrapN(i - 1), b = wrapN(i + 1), dx = h.x[b] - h.x[a], dz = h.z[b] - h.z[a], l = Math.hypot(dx, dz) || 1; nx[i] = -dz / l; nz[i] = dx / l }
  const mix = (a: ArrayLike<number>, s: number) => { const i = Math.floor(s), f = s - i; return a[wrapN(i)] * (1 - f) + a[wrapN(i + 1)] * f }
  // The last row of the grid may sit less than two metres from the first.
  const lift = (s: number, l: number) => {
    s = ((s % N) + N) % N
    const r = Math.min(R - 1, Math.floor(s / rowM)), r1 = r + 1 < R ? r + 1 : 0, f = Math.min(1, (s - r * rowM) / (r1 ? rowM : N - r * rowM)), c = Math.max(0, Math.min(W - 1.001, l + mid)), j = Math.floor(c), g = c - j
    return ((rise[r * W + j] * (1 - g) + rise[r * W + j + 1] * g) * (1 - f) + (rise[r1 * W + j] * (1 - g) + rise[r1 * W + j + 1] * g) * f) / 200
  }
  const P = (s: number, l: number, up: number, out: THREE.Vector3) => out.set(mix(h.x, s) + mix(nx, s) * l, mix(h.y, s) + lift(s, l) + up, mix(h.z, s) + mix(nz, s) * l)

  // ---- the lap: the measured racing line
  const t = h.line, n = t.x.length, ds = t.step, wrap = (i: number) => ((i % n) + n) % n, zero = () => new Float64Array(n)
  const p: Path = { n, step: ds, x: Float64Array.from(t.x), y: Float64Array.from(t.y), z: Float64Array.from(t.z), nx: zero(), nz: zero(), off: zero(), k: zero(), lk: zero() }
  for (let i = 0; i < n; i++) { const a = wrap(i - 1), b = wrap(i + 1), dx = p.x[b] - p.x[a], dz = p.z[b] - p.z[a], l = Math.hypot(dx, dz) || 1; p.nx[i] = -dz / l; p.nz[i] = dx / l }
  for (let i = 0; i < n; i++) {
    const a = wrap(i - 5), b = wrap(i + 5), ax = p.x[a], az = p.z[a], bx = p.x[i], bz = p.z[i], cx = p.x[b], cz = p.z[b]
    p.k[i] = p.lk[i] = (2 * ((bx - ax) * (cz - az) - (bz - az) * (cx - ax))) / (Math.hypot(bx - ax, bz - az) * Math.hypot(cx - bx, cz - bz) * Math.hypot(cx - ax, cz - az) || 1)
  }
  const real: RealLap | null = file.lap && t.s ? { ...file.lap, s: t.s, start: t.start } : null
  const run: Run = real ?? { ...simulate(p, CAR), start: t.gate }
  const sAt = (q: number) => { const x = Math.max(0, Math.min(run.s.length - 1.001, q * 10)), i = Math.floor(x); return run.s[i] + (run.s[i + 1] - run.s[i]) * (x - i) }
  const uOf = (q: number) => (run.start + sAt(q)) / ds
  const lineAt = (u: number, up: number, out: THREE.Vector3) => out.set(cubic(p.x, u), cubic(p.y, u) + up, cubic(p.z, u))
  // Where the racing line runs beside the base line, and where the driver brakes, for the rubber on the road.
  const off = new Float64Array(N), hard = new Float64Array(N)
  for (let i = 0; i < N; i++) { const u = (i / N) * n; off[i] = (cubic(p.x, u) - h.x[i]) * nx[i] + (cubic(p.z, u) - h.z[i]) * nz[i] }
  for (let i = 0; i < run.s.length; i++) if (run.brk[i]) { const s = Math.round((uOf(i / 10) / n) * N); for (let j = -5; j <= 5; j++) hard[wrapN(s + j)] = 1 }

  // ---- the ground: a map of what lies where, each square looked up in a short list of colours
  const [GR, GW] = data.shape('what'), TALL = 7600, blocks = Math.ceil(GR / TALL), sheetW = GW * blocks, sheetH = TALL + 4, cells = new Uint8Array(sheetW * sheetH)
  for (let b = 0; b < blocks; b++) for (let y = 0; y < sheetH; y++) { const r = ((b * TALL + y - 2) % GR + GR) % GR; cells.set(what.subarray(r * GW, r * GW + GW), y * sheetW + b * GW) }
  const flat = (d: Uint8Array, w: number, hh: number) => { const x = keep(new THREE.DataTexture(d, w, hh, THREE.RedFormat)); x.unpackAlignment = 1; x.needsUpdate = true; return x }
  const map = flat(cells, sheetW, sheetH), [CW, CH] = data.shape('cover'), cover = flat(data.cover as Uint8Array, CH, CW)
  const list = new Uint8Array(256 * 4); pal.slice(0, 256).forEach((c, i) => list.set([c[1], c[2], c[3], c[0] * 40], i * 4))
  const colours = keep(new THREE.DataTexture(list, 256, 1)); colours.colorSpace = THREE.SRGBColorSpace; colours.needsUpdate = true
  /** Shared look of the ground. `where` gives the place in the map; `rubber` darkens the racing line. */
  const soil = (what: THREE.Texture, wide: number, high: number, taps: number, across: number, along: number, rubber: boolean) => {
    const m = keep(new THREE.MeshStandardMaterial({ map: road, normalMap: rubber ? roadN : null, normalScale: new THREE.Vector2(0.35, 0.35), roughness: 0.96 }))
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { what: { value: what }, list: { value: colours }, turf: { value: grass }, stones: { value: gravel }, size: { value: new THREE.Vector2(wide, high) } })
      sh.vertexShader = 'attribute vec4 place; varying vec4 vWhere; varying vec2 vG;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvWhere = place; vG = position.xz;')
      sh.fragmentShader = `uniform sampler2D what, list, turf, stones; uniform vec2 size; varying vec4 vWhere; varying vec2 vG;
        float grey(vec3 c) { return dot(c, vec3(.34)); }
        float id(vec2 c) { return floor(texelFetch(what, ivec2(clamp(c, vec2(0.), size - 1.)), 0).r * 255. + .5); }
        vec4 look(float i) { return texelFetch(list, ivec2(int(i + .5), 0), 0); }
      ` + sh.fragmentShader.replace('#include <map_fragment>', `
        vec2 q = vWhere.xy, c0 = floor(q), f = q - c0;
        vec4 near = vec4(id(c0), id(c0 + vec2(1., 0.)), id(c0 + vec2(0., 1.)), id(c0 + 1.));
        float A = near.x, B = near.x, part = 1.;
        vec4 rim = vec4(id(c0 + vec2(-1., ${-taps}.)), id(c0 + vec2(2., ${-taps}.)), id(c0 + vec2(-1., ${taps + 1}.)), id(c0 + vec2(2., ${taps + 1}.)));
        if (any(notEqual(near, near.xxxx)) || any(notEqual(rim, near.xxxx))) { // an edge: weigh the squares round it, so it runs smoothly instead of in steps
          vec4 sum = vec4(0.);
          for (int y = ${-taps}; y <= ${taps + 1}; y++) for (int x = -1; x <= 2; x++) {
            vec2 o = vec2(float(x), float(y)), d = (o - f) / vec2(${across.toFixed(2)}, ${along.toFixed(2)}); float w = exp(-.5 * dot(d, d));
            sum += w * (1. - step(.5, abs(near - id(c0 + o))));
          }
          float top = max(max(sum.x, sum.y), max(sum.z, sum.w)), second = 0.; vec4 other = vec4(0.);
          A = sum.x == top ? near.x : sum.y == top ? near.y : sum.z == top ? near.z : near.w;
          other = sum * step(.5, abs(near - A)); second = max(max(other.x, other.y), max(other.z, other.w));
          B = second <= 0. ? A : other.x == second ? near.x : other.y == second ? near.y : other.z == second ? near.z : near.w;
          part = top / (top + second);
        }
        vec4 ca = look(A), cb = look(B); vec2 kd = vec2(ca.a, cb.a) * 6.375;
        float blur = clamp(fwidth(q.x) + fwidth(q.y) * .5, .06, .5), ragged = (texture2D(stones, vG / 1.3).r - .33) * .35 * step(.1, max(ca.a, cb.a)); // grass and gravel have ragged edges, paint does not
        part = clamp(.5 + (part - .5 + ragged * (part < .7 ? 1. : 0.)) / blur, .5, 1.);
        vec3 base = mix(cb.rgb, ca.rgb, part);
        vec2 isG = 1. - step(.5, abs(kd - 1.)), isS = 1. - step(.5, abs(kd - 2.));
        float grassy = mix(isG.y, isG.x, part), stony = mix(isS.y, isS.x, part), firm = clamp(1. - grassy - stony, 0., 1.);
        float t1 = grey(texture2D(map, vG / 4.).rgb) / max(.001, grey(textureLod(map, vG / 4., 9.).rgb)), t2 = grey(texture2D(map, vG / 71.).rgb) / max(.001, grey(textureLod(map, vG, 9.).rgb));
        float g1 = grey(texture2D(turf, vG / 2.3).rgb) / max(.001, grey(textureLod(turf, vG, 9.).rgb)), g2 = grey(texture2D(turf, vG.yx / 23.).rgb) / max(.001, grey(textureLod(turf, vG, 9.).rgb));
        float s1 = grey(texture2D(stones, vG / 1.7).rgb) / max(.001, grey(textureLod(stones, vG, 9.).rgb)), s2 = grey(texture2D(stones, vG / 19.).rgb) / max(.001, grey(textureLod(stones, vG, 9.).rgb));
        float feel = firm * (mix(1., t1, .22) * mix(1., t2, .22) * .95) + grassy * (mix(1., g1, .7) * mix(1., g2, .6)) + stony * (mix(1., s1, .8) * mix(1., s2, .4));
        diffuseColor.rgb = base * feel * mix(vec3(1.), vec3(1.28, 1.36, 1.02), grassy); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(grey(diffuseColor.rgb)) * vec3(1.05, 1., .82), grassy * .3);
        ${rubber ? `float off = vWhere.z, w1 = abs(abs(off) - .8), grain = .75 + t1 * .3;
        diffuseColor.rgb *= 1. - firm * smoothstep(.0, .09, grey(base)) * step(abs(off), 7.) * clamp((.24 + vWhere.w * .24) * exp(-w1 * w1 / .3) * grain + .2 * exp(-off * off / 9.), 0., .65);` : ''}`)
        .replace('#include <normal_fragment_maps>', rubber ? '#include <normal_fragment_maps>\nnormal = normalize(mix(nonPerturbedNormal, normal, firm));' : '')
    }
    m.customProgramCacheKey = () => `soil${rubber}${taps}`
    return matte(m, 0.08)
  }
  const ground = soil(map, sheetW, sheetH, lite ? 1 : 2, 0.8, lite ? 1.1 : 1.7, true), v = new THREE.Vector3(), e = new THREE.Vector3(), LONG = 100
  for (let from = 0; from < N; from += LONG) {
    const to = Math.min(N, from + LONG), rows = Math.max(1, Math.round((to - from) / rowM)), pos = new Float32Array((rows + 1) * W * 3), nor = new Float32Array((rows + 1) * W * 3), uv = new Float32Array((rows + 1) * W * 2), place = new Float32Array((rows + 1) * W * 4), ix: number[] = [], b = Math.floor(from / h.ribbon.along / TALL)
    for (let i = 0; i <= rows; i++) {
      const s = from + ((to - from) * i) / rows, a = mix(h.reach[0], s), z = mix(h.reach[1], s), o = mix(off, s), hb = mix(hard, s), sx = mix(nx, s), sz = mix(nz, s), dy = (mix(h.y, s + 1) - mix(h.y, s - 1)) / 2
      for (let j = 0; j < W; j++) {
        const l = Math.max(-a, Math.min(z, j - mid)), k = i * W + j
        P(s, l, 0, v); pos.set([v.x, v.y, v.z], k * 3); uv.set([l / 4, s / 4], k * 2)
        const across = (lift(s, l + 0.7) - lift(s, l - 0.7)) / 1.4, along = dy + (lift(s + 2, l) - lift(s - 2, l)) / 4
        e.set(-sx * across - sz * along, 1, -sz * across + sx * along).normalize(); nor.set([e.x, e.y, e.z], k * 3)
        place.set([(l + SPAN) / h.ribbon.across + b * GW, s / h.ribbon.along - b * TALL + 2, l - o, hb], k * 4)
        if (i && j && (j - mid > -a || true)) { const q = k; if (j - 1 - mid < z && j - mid > -a) ix.push(q - W - 1, q - W, q - 1, q - W, q, q - 1) }
      }
    }
    const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('place', new THREE.BufferAttribute(place, 4)); g.setIndex(ix)
    const m = new THREE.Mesh(g, ground); m.receiveShadow = true; group.add(m)
  }

  // ---- the country beyond, left out where the measured ground already lies
  const [LW, LH] = data.shape('land'), LQ = h.land.q * 2, landY = (x: number, z: number) => {
    const a = Math.max(0, Math.min(LW - 1.001, (x - h.land.x) / LQ)), b = Math.max(0, Math.min(LH - 1.001, (z - h.land.z) / LQ)), i = Math.floor(a), j = Math.floor(b), f = a - i, g = b - j, y = (i: number, j: number) => data.land[i * LH + j]
    return h.land.y + ((y(i, j) * (1 - f) + y(i + 1, j) * f) * (1 - g) + (y(i, j + 1) * (1 - f) + y(i + 1, j + 1) * f) * g) / 100
  }
  {
    const far = soil(cover, CH, CW, 1, 0.8, 0.8, false), pos = new Float32Array(LW * LH * 3), place = new Float32Array(LW * LH * 4), uv = new Float32Array(LW * LH * 2), ix: number[] = []
    for (let i = 0; i < LW; i++) for (let j = 0; j < LH; j++) {
      const k = i * LH + j, x = h.land.x + i * LQ, z = h.land.z + j * LQ
      pos.set([x, h.land.y + data.land[k] / 100 - (data.inside[k] ? 0.9 : 0.06), z], k * 3); place.set([j * 2, i * 2, 99, 0], k * 4); uv.set([x / 4, z / 4], k * 2)
      if (i && j) { const a = k - LH - 1, b = k - LH, c = k - 1; if (!(data.inside[a] && data.inside[b] && data.inside[c] && data.inside[k])) ix.push(a, c, b, b, c, k) }
    }
    const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('place', new THREE.BufferAttribute(place, 4)); g.setIndex(ix); g.computeVertexNormals()
    const m = new THREE.Mesh(g, far); m.receiveShadow = true; group.add(m)
  }

  // ---- flat-coloured shapes, gathered into one mesh per stretch of road so only what is in view is drawn
  type Bag = { pos: number[]; col: number[]; uv: number[] }
  const bags = new Map<THREE.Material, Map<string, Bag>>()
  const bag = (m: THREE.Material, x: number, z: number) => { const a = bags.get(m) ?? bags.set(m, new Map()).get(m)!, k = `${Math.floor(x / 140)},${Math.floor(z / 140)}`; return a.get(k) ?? a.set(k, { pos: [], col: [], uv: [] }).get(k)! }
  type V = [number, number, number]
  const quad = (m: THREE.Material, a: V, b: V, c: V, d: V, col: THREE.Color, t: number[] = [0, 0, 1, 0, 1, 1, 0, 1]) => {
    const g = bag(m, a[0], a[2])
    g.pos.push(...a, ...b, ...c, ...a, ...c, ...d); g.uv.push(t[0], t[1], t[2], t[3], t[4], t[5], t[0], t[1], t[4], t[5], t[6], t[7])
    for (let i = 0; i < 6; i++) g.col.push(col.r, col.g, col.b)
  }
  const at = (s: number, l: number, up: number): V => { P(s, l, up, v); return [v.x, v.y, v.z] }
  const paper = (o: THREE.MeshStandardMaterialParameters, sheen = 0.08) => matte(keep(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.92, ...o })), sheen)
  const top = (f: number) => ({ polygonOffset: true, polygonOffsetFactor: -f, polygonOffsetUnits: -f * 2 })
  /** Values of a stored series at any place between its rows. */
  const between = (rows: number[], a: number[]) => { let i = 0; return (r: number) => { while (i > 0 && rows[i] > r) i--; while (i < rows.length - 2 && rows[i + 1] < r) i++; const d = rows[i + 1] - rows[i] || 1, f = Math.max(0, Math.min(1, (r - rows[i]) / d)); return a[i] + ((a[i + 1] ?? a[i]) - a[i]) * f } }
  /** Every place a band needs a new row: where it was measured, and often enough to follow the road. */
  const stops = (rows: number[], extra: number[], gap: number) => { const all = [...new Set([...rows, ...extra])].filter((r) => r >= rows[0] && r <= rows[rows.length - 1]).sort((a, b) => a - b), out: number[] = []; all.forEach((r, i) => { if (i) { const a = all[i - 1], m = Math.ceil((r - a) / gap); for (let j = 1; j < m; j++) out.push(a + ((r - a) * j) / m) } out.push(r) }); return out }

  // ---- painted lines
  const worn = keep(wornPicture()), lineM = paper({ roughness: 0.95, map: worn, ...top(2) })
  for (const [c, rows, l0, l1] of h.paint) {
    const a = between(rows, l0), b = between(rows, l1), all = stops(rows, [], 2.5)
    for (let i = 1; i < all.length; i++) { const r = all[i - 1], q = all[i], w = [r / 3, 0, r / 3, 0.2, q / 3, 0.2, q / 3, 0]; quad(lineM, at(r, a(r), 0.012), at(r, b(r), 0.012), at(q, b(q), 0.012), at(q, a(q), 0.012), tone[c], w) }
  }

  // ---- kerbs: real edges, real height across, and every painted block where it is
  const kerbM = paper({ roughness: 0.9, map: worn, ...top(3) }, 0.12), cuts = [0, 1 / 6, 1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4, 5 / 6, 1]
  for (const [s0, , rows, l0, l1, prof, lanes] of h.kerbs) {
    const a = between(rows, l0), b = between(rows, l1), hs = Array.from({ length: 7 }, (_, j) => between(rows, prof.map((r) => r[j] / 1000)))
    const high = (r: number, f: number) => { const x = Math.min(5.999, f * 6), j = Math.floor(x); return hs[j](r) * (1 - (x - j)) + hs[j + 1](r) * (x - j) }
    const spot = (r: number, f: number, down = 0) => { const l = a(r) + (b(r) - a(r)) * f; return at(s0 + r, l, down ? -0.04 : Math.max(0.014, high(r, f) + 0.006)) }
    lanes.forEach(([from, cols], j) => {
      const all = stops(rows, from, 1.5); let k = 0
      for (let i = 1; i < all.length; i++) {
        const r = all[i - 1], q = all[i]; while (k + 1 < from.length && from[k + 1] <= r + 1e-4) k++
        const c = tone[cols[k]], w = [r / 2, 0, r / 2, 0.15, q / 2, 0.15, q / 2, 0]
        for (let x = j * 2; x < j * 2 + 2; x++) quad(kerbM, spot(r, cuts[x]), spot(r, cuts[x + 1]), spot(q, cuts[x + 1]), spot(q, cuts[x]), c, w)
        if (j === 0) quad(kerbM, spot(r, 0, 1), spot(r, 0), spot(q, 0), spot(q, 0, 1), c, w)
        if (j === lanes.length - 1) quad(kerbM, spot(r, 1), spot(r, 1, 1), spot(q, 1, 1), spot(q, 1), c, w)
      }
    })
  }

  // ---- barriers and fences
  const seam = keep(draw(128, 64, (g) => { g.fillStyle = '#fff'; g.fillRect(0, 0, 128, 64); g.fillStyle = '#0003'; g.fillRect(0, 0, 3, 64); g.fillRect(0, 58, 128, 6); g.fillStyle = '#0001'; g.fillRect(0, 0, 128, 5) }))
  const looks = [paper({ map: keep(railPicture()), roughness: 0.65, metalness: 0.1 }, 0.4), paper({ map: keep(tyrePicture(true)), roughness: 1 }), paper({ map: seam, roughness: 0.85 }, 0.15), paper({ map: seam, roughness: 0.95 }), keep(new THREE.MeshStandardMaterial({ map: keep(wirePicture()), transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide, roughness: 0.8 }))]
  const LEN = [4, 1.3, 2, 4, 0.2], poles: number[][] = [], white = new THREE.Color(1, 1, 1), c1 = new THREE.Color()
  // Steel, concrete and foam pictures already carry a grey of their own, so lift the measured colour to match.
  const GAIN = [1, 1.25, 1.05, 1.2, 1], steel = new THREE.Color('#d5d8da'), hsl = { h: 0, s: 0, l: 0 }
  for (const [kind, side, s0, rows, front, back, tops, foot, from, cols] of h.walls) {
    const g = side ? 1 : -1, a = between(rows, front), b = between(rows, back), y = between(rows, tops), all = stops(rows, kind === 4 ? [] : from, 2), m = looks[kind], L = LEN[kind]; let k = 0
    for (let i = 1; i < all.length; i++) {
      const r = all[i - 1], q = all[i]; while (k + 1 < from.length && from[k + 1] <= r + 1e-4) k++
      const c = kind === 4 ? white : c1.copy(tone[cols[k]]).multiplyScalar(GAIN[kind])
      if (!kind) { c.getHSL(hsl); if (hsl.s < 0.35) c.lerp(steel, 0.8); else c.multiplyScalar(1.7) } // bare steel looks the same everywhere; painted rail keeps its colour
      const f0 = kind === 4 ? foot : -0.2, y0 = y(r), y1 = y(q), u0 = r / L, u1 = q / L, V1 = kind === 4 ? (y0 - f0) / 0.2 : 1
      const A = at(s0 + r, g * a(r), f0), B = at(s0 + q, g * a(q), f0), A1: V = [A[0], A[1] - f0 + y0, A[2]], B1: V = [B[0], B[1] - f0 + y1, B[2]]
      quad(m, A, B, B1, A1, c, [u0, 0, u1, 0, u1, V1, u0, V1])
      if (kind === 4) { if (Math.floor((s0 + r) / 4) !== Math.floor((s0 + q) / 4)) poles.push([B[0], B[1] - f0 - 0.2, B[2], y1 + 0.2, 0.09]); continue }
      const C = at(s0 + r, g * b(r), f0), D = at(s0 + q, g * b(q), f0), C1: V = [C[0], A1[1], C[2]], D1: V = [D[0], B1[1], D[2]]
      quad(m, A1, B1, D1, C1, c, [u0, 0.8, u1, 0.8, u1, 0.95, u0, 0.95]); quad(m, D, C, C1, D1, c, [u1, 0, u0, 0, u0, 1, u1, 1])
    }
  }
  for (const [x, z, y, tall] of h.posts) poles.push([x, y, z, tall, tall > 9 ? 0.28 : 0.14])
  const post = keep(new THREE.InstancedMesh(keep(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)), matte(keep(new THREE.MeshStandardMaterial({ color: '#5d6367', roughness: 0.7 })), 0.3), Math.max(1, poles.length))), mt = new THREE.Matrix4()
  poles.forEach(([x, y, z, tall, w], i) => post.setMatrixAt(i, mt.makeScale(w, tall, w).setPosition(x, y, z))); post.count = poles.length; post.frustumCulled = false; group.add(post)

  // ---- buildings, stands, bridges, tents and vehicles, from their outlines and roof slopes
  const plain = paper({ roughness: 0.9 }), houseM = paper({ map: keep(housePicture()), roughness: 0.85 }, 0.2), roofM = paper({ map: keep(roofPicture()), roughness: 0.9 }, 0.15), crowdM = paper({ map: keep(crowdPicture()), roughness: 1 })
  for (const [kind, onGround, covers, tc, sc, base, [ax, az], [mx, mz, my], rings, tall] of h.slabs) {
    if (covers > 45) continue // a tunnel roof would hide the car from the helicopter
    const pts = rings.map((r) => { const o: THREE.Vector2[] = []; for (let i = 0; i < r.length; i += 2) o.push(new THREE.Vector2(r[i], r[i + 1])); return o })
    const high = new Map<THREE.Vector2, number>(); if (tall) pts.forEach((q, i) => q.forEach((w, j) => high.set(w, tall[i][j])))
    const stands = onGround && !(kind === 1 && my - base > 12 && ((Math.hypot(ax, az) < 0.06 && !tall) || Math.abs(THREE.ShapeUtils.area(pts[0])) < 200)) // a level sheet or a small fitting high over the seats hangs there, it is not a tower
    if (THREE.ShapeUtils.area(pts[0]) < 0) pts[0].reverse(); for (const q of pts.slice(1)) if (THREE.ShapeUtils.area(q) > 0) q.reverse()
    const y = (q: THREE.Vector2) => high.get(q) ?? my + ax * (q.x - mx) + az * (q.y - mz), slope = Math.hypot(ax, az), rows = kind === 1 && (slope > 0.12 || !!tall)
    let edge = new THREE.Vector2(1, 0), far = 0 // rows of seats run along the slope's level lines, or along the longest side of a stand that bends
    if (rows && slope <= 0.12) pts[0].forEach((q, i) => { const w = pts[0][(i + 1) % pts[0].length], l = q.distanceTo(w); if (l > far) { far = l; edge = w.clone().sub(q).divideScalar(l) } })
    const lean = slope > (rows ? 0.12 : 0.02), ux = lean ? -az / slope : edge.x, uz = lean ? ax / slope : edge.y, all = pts.flat(), m = rows ? crowdM : kind === 0 && !stands ? roofM : kind === 3 ? roofM : plain
    const col = rows ? white : m === roofM ? c1.copy(tone[tc]).multiplyScalar(1.25).clone() : tone[tc], g = bag(m, mx, mz)
    for (const f of THREE.ShapeUtils.triangulateShape(pts[0], pts.slice(1))) for (const j of [f[0], f[2], f[1]]) {
      const q = all[j], a = q.x * ux + q.y * uz, b = (q.x * -uz + q.y * ux) * (lean && ux * az - uz * ax < 0 ? -1 : 1)
      g.pos.push(q.x, y(q), q.y); g.col.push(col.r, col.g, col.b); g.uv.push(rows ? a / 13.5 : a / 4, rows ? b / 13 : b / 4)
    }
    const side = kind === 3 ? c1.copy(tone[sc]).multiplyScalar(1.5).clone() : tone[sc], sm = kind === 3 ? houseM : plain
    for (const ring of pts) { let run = 0; ring.forEach((q, i) => { const w = ring[(i + 1) % ring.length], l = q.distanceTo(w), y0 = y(q), y1 = y(w), deep = onGround && !stands ? 0.6 : Math.max(0.45, my - base), b0 = stands ? base - 0.4 : y0 - deep, b1 = stands ? base - 0.4 : y1 - deep; quad(sm, [q.x, b0, q.y], [w.x, b1, w.y], [w.x, y1, w.y], [q.x, y0, q.y], side, [run / 14, (b0 - base) / 13, (run + l) / 14, (b1 - base) / 13, (run + l) / 14, (y1 - base) / 13, run / 14, (y0 - base) / 13]); run += l }) }
  }
  const flatOnes = new Set<THREE.Material>([lineM, kerbM, looks[4]])
  for (const [m, parts] of bags) for (const b of parts.values()) {
    const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2)); g.computeVertexNormals()
    const o = new THREE.Mesh(g, m); o.receiveShadow = m !== looks[4]; o.castShadow = !flatOnes.has(m); group.add(o)
  }

  // ---- every tree where it stands
  const tr = data.trees, wood: number[][][] = [[], [], [], []]
  for (let i = 0; i < tr.length; i += 5) {
    if (lite && i % 10 && tr.length > 20000) continue
    const x = tr[i] / 4, z = tr[i + 1] / 4, tall = tr[i + 3] / 10, wide = Math.max(tr[i + 4] / 10, tall * 0.45), slim = wide < tall * 0.62
    wood[(slim ? 0 : 2) + (rand(i + 1) > 0.5 ? 1 : 0)].push([x, Math.min(tr[i + 2] / 10, landY(x, z) + 0.4) - 0.2, z, tall * 1.04, wide, rand(i + 2) * 6.3])
  }
  grove(group, keep, leaves, wood, h.leaf)

  // ---- racing line, coloured by what the driver is doing
  const doing = new Float32Array(n * 3)
  for (let i = 0, q = 0; i < run.s.length; i++) {
    const c = run.brk[i] ? [1, 0.12, 0.06] : run.thr[i] > 95 ? [0.92, 0.95, 0.93] : [1, 0.68, 0.1], to = Math.floor((run.start + run.s[i]) / ds)
    if (!i) q = to
    for (; q <= to; q++) doing.set(c, wrap(q) * 3)
  }
  const pos: number[] = [], col: number[] = [], ix: number[] = []
  for (let i = 0; i <= n; i++) {
    const j = wrap(i), s = t.slope[j]
    for (const o of [-0.06, 0.06]) { pos.push(p.x[j] + p.nx[j] * o, p.y[j] + s * o + 0.03, p.z[j] + p.nz[j] * o); col.push(doing[j * 3], doing[j * 3 + 1], doing[j * 3 + 2]) }
    if (i) { const q = i * 2; ix.push(q - 2, q - 1, q, q, q - 1, q + 1) }
  }
  const lg = keep(new THREE.BufferGeometry()); lg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); lg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); lg.setIndex(ix)
  const line = new THREE.Mesh(lg, keep(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide, ...top(5) }))); line.renderOrder = 3; group.add(line)

  group.add(model.car)
  const slope = Float64Array.from(t.slope)
  const { here, update } = makeDriver({ run, model, sun, SUN, uOf, ds, lineAt, bend: (u) => cubic(p.lk, u), slope: (u) => cubic(slope, u), city: street })
  return { group, run, real, measured: true, path: p, line, kerbs: h.kerbs.length, here, update, dispose() { bin.forEach((x) => x.dispose()) } }
}
