import * as THREE from 'three'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'
import { anyCar } from './anyCar'
import { crowdPicture, draw, housePicture, railPicture, rand, roofPicture, tyrePicture, wirePicture, wornPicture } from './drawn'
import { cubic, makeDriver } from './driver'
import { CAR, LapFile, Path, RealLap, Run, simulate } from './lap'
import type { LapWorld } from './lapWorld'
import { boxOf, HILL, inside, Lay, makeSetting, makeTown, moorBoats, Place, plantTrees, surround } from './setting'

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
export async function makeTrackWorld(id: string, place: Place, kinds: Uint8ClampedArray, shot: HTMLImageElement | null, file: LapFile, street: boolean, lite: boolean): Promise<LapWorld> {
  const group = new THREE.Scene(), bin: { dispose(): void }[] = [], keep = <T extends { dispose(): void }>(x: T) => (bin.push(x), x)
  const tl = new THREE.TextureLoader()
  const pic = async (f: string, colour = true) => { const t = keep(await tl.loadAsync(`/world/${f}.webp`)); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = lite ? 4 : 12; if (colour) t.colorSpace = THREE.SRGBColorSpace; return t }
  const [data, road, roadN, grass, gravel, sky, light, model, lays] = await Promise.all([
    open(id), pic('asphalt_diff'), pic('asphalt_nor', false), pic('grass_diff'), pic('gravel_diff'), pic('sky'), new HDRLoader().loadAsync('/world/sky.hdr'), anyCar(id, file.lap), fetch('/survey/places.json').then((r) => r.json() as Promise<Record<string, Lay>>),
  ])
  bin.push(light, model)
  const { head: h, what, rise } = data
  // Reference tarmac is far too dark, and plain paving too orange. Lift the one and calm the other; painted run-off keeps its colour.
  const pal = h.palette.map(([k, r, g, b]) => {
    if (k === 3 && Math.min(r, g, b) > 240) { k = 0; r = g = b = 105 } // white "water" is the paddock road in Monaco
    if (k === 1 && Math.max(r, g, b) - Math.min(r, g, b) < 24 && r >= g && r > 85) k = 0 // grey "grass" is paving
    if (k === 7) { const m = (r + g + b) / 3, f = Math.min(1, 34 / (Math.max(r, g, b) - Math.min(r, g, b) + 1) + 0.25); r = m + (r - m) * f; g = m + (g - m) * f; b = m + (b - m) * f }
    if (k === 0) { const hi = Math.max(r, g, b), lo = Math.min(r, g, b), m = (r + g + b) / 3; if (hi - lo < 22 && m < 110) { const t = 52 + m * 0.53; r = t + (r - m) * 0.5; g = t + (g - m) * 0.5; b = t + (b - m) * 0.5 + 1.5 } else if (r > g * 1.06 && g > b * 1.06 && r - b > 24) { const f = 0.38; r = m + (r - m) * f; g = m + (g - m) * f; b = m + (b - m) * f } }
    if (k === 1 && g >= r && g > b) { const m = (r + g + b) / 3; if (m < 70) { const f = (42 + m * 0.4) / Math.max(m, 12); r *= f; g *= f; b *= f } } // grass as dark as the reference has it reads as black
    return [k, r, g, b]
  })
  const tone = pal.map((c) => new THREE.Color().setRGB(c[1] / 255, c[2] / 255, c[3] / 255, THREE.SRGBColorSpace))
  const set = makeSetting(id, group, keep, lite, h.x, h.z, sky, light), { SUN, sun } = set, matte = set.finish, clear = <T extends THREE.Material>(m: T, sheen: number) => set.finish(m, sheen, true)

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

  // The white edge lines of the road, sideways from the base line. Only long lines count, as short ones are grid boxes and text.
  const marks: number[][] = Array.from({ length: N }, () => [])
  for (const [, along, a, b] of h.paint) {
    if (along.length < 2 || along[along.length - 1] - along[0] < 50) continue
    for (let q = 1, s = Math.ceil(along[0]); q < along.length; q++) for (; s <= along[q]; s++) { const f = (s - along[q - 1]) / (along[q] - along[q - 1] || 1); marks[wrapN(s)].push((a[q - 1] + b[q - 1] + f * (a[q] + b[q] - a[q - 1] - b[q - 1])) / 2) }
  }
  const edges = [new Float64Array(N).fill(NaN), new Float64Array(N).fill(NaN)]
  // Where the racing line runs well inside the road, its two neighbours are the edges.
  for (let i = 0; i < N; i++) {
    if (marks[i].some((l) => Math.abs(l - off[i]) < 1.2)) continue
    const lo = Math.max(...marks[i].filter((l) => l < off[i])), hi = Math.min(...marks[i].filter((l) => l > off[i]))
    if (hi - lo > 7 && hi - lo < 18) { edges[0][i] = lo; edges[1][i] = hi }
  }
  const rims = edges.map((e, side) => {
    // In the corners, where it touches them, follow each line on from there, from both directions.
    const walk = (d: 1 | -1) => { const out = Float64Array.from(e), miss = new Float64Array(N).fill(1e9); let at = NaN, gone = 0; for (let k = 0; k < N * 2; k++) { const i = wrapN(k * d); if (e[i] === e[i]) { at = e[i]; gone = 0 } else if (at === at) { const near = marks[i].reduce((m, l) => (Math.abs(l - at) < Math.abs(m - at) ? l : m), Infinity); if (Math.abs(near - at) < 0.5) at = near; else gone++; out[i] = at } miss[i] = at === at ? gone : 1e9 } return { out, miss } }
    const A = walk(1), B = walk(-1), raw = Float64Array.from(e, (v, i) => { if (v === v) return v; const a = A.miss[i], b = B.miss[i]; if (a > 1e8 && b > 1e8) return off[i] + (side ? 1 : -1) * file.half; return a + b === 0 ? (A.out[i] + B.out[i]) / 2 : (A.out[i] * b + B.out[i] * a) / (a + b) })
    const calm = raw.map((_, i) => { const w = [] as number[]; for (let j = -20; j <= 20; j += 2) w.push(raw[wrapN(i + j)]); return w.sort((x, y) => x - y)[10] })
    return calm.map((_, i) => { let t = 0; for (let j = -8; j <= 8; j += 2) t += calm[wrapN(i + j)]; return t / 9 })
  })
  const sides = (u: number): [number, number] => { const s = (u / n) * N, o = mix(off, s); return [mix(rims[0], s) - o, mix(rims[1], s) - o] }

  // ---- the ground: a map of what lies where, each square looked up in a short list of colours
  const [GR, GW] = data.shape('what'), TALL = 7600, blocks = Math.ceil(GR / TALL), sheetW = GW * blocks, sheetH = TALL + 4, cells = new Uint8Array(sheetW * sheetH)
  for (let b = 0; b < blocks; b++) for (let y = 0; y < sheetH; y++) { const r = ((b * TALL + y - 2) % GR + GR) % GR; cells.set(what.subarray(r * GW, r * GW + GW), y * sheetW + b * GW) }
  const flat = (d: Uint8Array, w: number, hh: number) => { const x = keep(new THREE.DataTexture(d, w, hh, THREE.RedFormat)); x.unpackAlignment = 1; x.needsUpdate = true; return x }
  const map = flat(cells, sheetW, sheetH), [CW, CH] = data.shape('cover'), cover = flat(data.cover as Uint8Array, CH, CW)
  const list = new Uint8Array(256 * 4); pal.slice(0, 256).forEach((c, i) => list.set([c[1], c[2], c[3], c[0] * 40], i * 4))
  const colours = keep(new THREE.DataTexture(list, 256, 1)); colours.colorSpace = THREE.SRGBColorSpace; colours.needsUpdate = true
  /** Shared look of the ground. `where` gives the place in the map; `rubber` darkens the racing line. */
  const soil = (what: THREE.Texture, wide: number, high: number, taps: number, across: number, along: number, rubber: boolean, real: THREE.Texture | null = null) => {
    const m = keep(new THREE.MeshStandardMaterial({ map: road, normalMap: rubber ? roadN : null, normalScale: new THREE.Vector2(0.35, 0.35), roughness: 0.96 }))
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { what: { value: what }, list: { value: colours }, turf: { value: grass }, stones: { value: gravel }, real: { value: real }, size: { value: new THREE.Vector2(wide, high) } })
      sh.vertexShader = `attribute vec4 place; varying vec4 vWhere; varying vec2 vG; ${real ? 'attribute vec3 geo; varying vec3 vGeo;' : ''} ${rubber ? 'attribute vec2 tunnel; varying vec2 vTun;' : ''}\n` + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\nvWhere = place; vG = position.xz; ${real ? 'vGeo = geo;' : ''} ${rubber ? 'vTun = tunnel;' : ''}`)
      sh.fragmentShader = `uniform sampler2D what, list, turf, stones${real ? ', real' : ''}; uniform vec2 size; ${real ? 'varying vec3 vGeo;' : ''} ${rubber ? 'varying vec2 vTun;' : ''} varying vec4 vWhere; varying vec2 vG;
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
        vec2 isG = 1. - step(.5, abs(kd - 1.)), isS = 1. - step(.5, abs(kd - 2.)), isW = 1. - step(.5, abs(kd - 3.)); gWet = mix(isW.y, isW.x, part);
        float grassy = mix(isG.y, isG.x, part), stony = mix(isS.y, isS.x, part), firm = clamp(1. - grassy - stony, 0., 1.);
        ${real ? 'vec4 sky = texture2D(real, vGeo.xy); base = mix(base, sky.rgb, vGeo.z); gWet = mix(gWet, smoothstep(.35, .65, sky.a), vGeo.z); grassy *= 1. - vGeo.z * .8;' : ''}
        float t1 = grey(texture2D(map, vG / 4.).rgb) / max(.001, grey(textureLod(map, vG / 4., 9.).rgb)), t2 = grey(texture2D(map, vG / 71.).rgb) / max(.001, grey(textureLod(map, vG, 9.).rgb));
        float g1 = grey(texture2D(turf, vG / 2.3).rgb) / max(.001, grey(textureLod(turf, vG, 9.).rgb)), g2 = grey(texture2D(turf, vG.yx / 23.).rgb) / max(.001, grey(textureLod(turf, vG, 9.).rgb));
        float s1 = grey(texture2D(stones, vG / 1.7).rgb) / max(.001, grey(textureLod(stones, vG, 9.).rgb)), s2 = grey(texture2D(stones, vG / 19.).rgb) / max(.001, grey(textureLod(stones, vG, 9.).rgb));
        float feel = firm * (mix(1., t1, .16) * mix(1., t2, .2)) + grassy * (mix(1., g1, .7) * mix(1., g2, .6)) + stony * (mix(1., s1, .8) * mix(1., s2, .4));
        diffuseColor.rgb = base * feel * mix(vec3(1.), vec3(1.12, 1.2, .96), grassy); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(grey(diffuseColor.rgb)) * vec3(1.05, 1., .82), grassy * .3);
        ${rubber ? `float off = vWhere.z, w1 = abs(abs(off) - .8), grain = .75 + t1 * .3;
        diffuseColor.rgb *= 1. - firm * smoothstep(.0, .06, grey(base)) * (1. - gWet) * step(abs(off), 7.) * clamp((.24 + vWhere.w * .24) * exp(-w1 * w1 / .3) * grain + .2 * exp(-off * off / 9.), 0., .65);` : ''}
        diffuseColor.rgb = mix(diffuseColor.rgb, seaTone, gWet);`)
        .replace('#include <normal_fragment_maps>', rubber ? '#include <normal_fragment_maps>\nnormal = normalize(mix(nonPerturbedNormal, normal, firm));' : '#include <normal_fragment_maps>')
        .replace('#include <aomap_fragment>', rubber ? `#include <aomap_fragment>
          if (vTun.x > .01) { float a = fract(vTun.y / 9.) - .5, pool = exp(-a * a * 9.) * (exp(-pow(vWhere.z - 3.4, 2.) / 7.) + exp(-pow(vWhere.z + 3.4, 2.) / 7.));
            reflectedLight.directDiffuse *= 1. - .93 * vTun.x; reflectedLight.indirectDiffuse *= 1. - .45 * vTun.x; reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.5, 1.16, .72) * (.28 + pool * 1.1) * vTun.x; }` : '#include <aomap_fragment>')
    }
    m.customProgramCacheKey = () => `soil${rubber}${taps}${!!real}`
    return set.finish(m, 0.08, HILL)
  }
  // Where a long roof covers the road: real tunnels are dark, with lamps in two rows along the ceiling.
  const roofed = new Float64Array(N)
  for (const s of h.slabs) if (s[2] > 25) { const ring: THREE.Vector2[] = []; for (let i = 0; i < s[8][0].length; i += 2) ring.push(new THREE.Vector2(s[8][0][i], s[8][0][i + 1])); for (let i = 0; i < N; i++) if (inside(ring, h.x[i], h.z[i])) roofed[i] = 1 }
  for (let i = 0, run = 0; i < N * 2; i++) { const k = wrapN(i); if (roofed[k]) { if (run && run < 30) for (let j = 1; j <= run; j++) roofed[wrapN(k - j)] = 1; run = 0 } else if (run || roofed[wrapN(k - 1)]) run++ } // short gaps between two roofs
  const ground = soil(map, sheetW, sheetH, lite ? 1 : 2, 0.8, lite ? 1.1 : 1.7, true), v = new THREE.Vector3(), e = new THREE.Vector3(), LONG = 100
  for (let from = 0; from < N; from += LONG) {
    const to = Math.min(N, from + LONG), rows = Math.max(1, Math.round((to - from) / rowM)), pos = new Float32Array((rows + 1) * W * 3), nor = new Float32Array((rows + 1) * W * 3), uv = new Float32Array((rows + 1) * W * 2), where = new Float32Array((rows + 1) * W * 4), tunnel = new Float32Array((rows + 1) * W * 2), ix: number[] = [], b = Math.floor(from / h.ribbon.along / TALL)
    for (let i = 0; i <= rows; i++) {
      const s = from + ((to - from) * i) / rows, a = mix(h.reach[0], s), z = mix(h.reach[1], s), o = mix(off, s), hb = mix(hard, s), sx = mix(nx, s), sz = mix(nz, s), dy = (mix(h.y, s + 1) - mix(h.y, s - 1)) / 2
      for (let j = 0; j < W; j++) {
        const l = Math.max(-a, Math.min(z, j - mid)), k = i * W + j
        P(s, l, 0, v); pos.set([v.x, v.y, v.z], k * 3); uv.set([l / 4, s / 4], k * 2)
        const across = (lift(s, l + 0.7) - lift(s, l - 0.7)) / 1.4, along = dy + (lift(s + 2, l) - lift(s - 2, l)) / 4
        e.set(-sx * across - sz * along, 1, -sz * across + sx * along).normalize(); nor.set([e.x, e.y, e.z], k * 3)
        where.set([(l + SPAN) / h.ribbon.across + b * GW, s / h.ribbon.along - b * TALL + 2, l - o, hb], k * 4); tunnel.set([mix(roofed, s), s], k * 2)
        if (i && j && (j - mid > -a || true)) { const q = k; if (j - 1 - mid < z && j - mid > -a) ix.push(q - W - 1, q - W, q - 1, q - W, q, q - 1) }
      }
    }
    const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('place', new THREE.BufferAttribute(where, 4)); g.setAttribute('tunnel', new THREE.BufferAttribute(tunnel, 2)); g.setIndex(ix)
    const m = new THREE.Mesh(g, ground); m.receiveShadow = true; group.add(m)
  }

  // ---- the country beyond, left out where the measured ground already lies
  const [LW, LH] = data.shape('land'), LQ = h.land.q * 2, landY = (x: number, z: number) => {
    const a = Math.max(0, Math.min(LW - 1.001, (x - h.land.x) / LQ)), b = Math.max(0, Math.min(LH - 1.001, (z - h.land.z) / LQ)), i = Math.floor(a), j = Math.floor(b), f = a - i, g = b - j, y = (i: number, j: number) => data.land[i * LH + j]
    return h.land.y + ((y(i, j) * (1 - f) + y(i + 1, j) * f) * (1 - g) + (y(i, j + 1) * (1 - f) + y(i + 1, j + 1) * f) * g) / 100
  }
  const land = surround(set, group, keep, place, kinds, shot, lays[id], grass, landY)
  {
    const far = soil(cover, CH, CW, 1, 0.8, 0.8, false, land.map), geo = new Float32Array(LW * LH * 3), gap = new Float32Array(LW * LH), pos = new Float32Array(LW * LH * 3), where = new Float32Array(LW * LH * 4), uv = new Float32Array(LW * LH * 2), ix: number[] = []
    for (let i = 0; i < LW; i++) for (let j = 0; j < LH; j++) {
      const k = i * LH + j, x = h.land.x + i * LQ, z = h.land.z + j * LQ
      const d = gap[k] = set.near(x, z), [gu, gv] = land.back(x, z); geo.set([gu, gv, THREE.MathUtils.smoothstep(d, 46, 82)], k * 3)
      pos.set([x, land.height(x, z) - (data.inside[k] ? 0.9 : 0.06), z], k * 3); where.set([j * 2, i * 2, 99, 0], k * 4); uv.set([x / 4, z / 4], k * 2)
      if (i && j) { const a = k - LH - 1, b = k - LH, c = k - 1; if (!(data.inside[a] && data.inside[b] && data.inside[c] && data.inside[k]) && Math.min(gap[a], gap[b], gap[c], d) < 118) ix.push(a, b, c, c, b, k) }
    }
    const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('place', new THREE.BufferAttribute(where, 4)); g.setAttribute('geo', new THREE.BufferAttribute(geo, 3)); g.setIndex(ix); g.computeVertexNormals()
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
  const looks = [paper({ map: keep(railPicture()), roughness: 0.65, metalness: 0.1 }, 0.35), paper({ map: keep(tyrePicture(true)), roughness: 1 }), paper({ map: seam, roughness: 0.85 }, 0.15), paper({ map: seam, roughness: 0.95 }), matte(keep(new THREE.MeshStandardMaterial({ map: keep(wirePicture()), transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide, roughness: 0.8 })), 0.2)]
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
  const tallOnes = set.night ? poles.filter((q) => q[3] > 9) : []
  if (tallOnes.length) { const lamp = keep(new THREE.InstancedMesh(keep(new THREE.BoxGeometry(1.9, 0.35, 1.9)), keep(new THREE.MeshBasicMaterial({ color: '#f6f8ff' })), tallOnes.length)); tallOnes.forEach(([x, y, z, tall], i) => lamp.setMatrixAt(i, mt.makeTranslation(x, y + tall, z))); lamp.frustumCulled = false; group.add(lamp) }

  // ---- buildings, stands, bridges, tents, boats and vehicles, from their outlines and roof slopes
  const over = (o: THREE.MeshStandardMaterialParameters, sheen = 0.08) => clear(keep(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.92, ...o })), sheen)
  const plain = over({ roughness: 0.9 }), houseM = over({ map: keep(housePicture()), roughness: 0.85 }, 0.2), roofM = over({ map: keep(roofPicture()), roughness: 0.9 }, 0.15), crowdM = over({ map: keep(crowdPicture()), roughness: 1 })
  const ringsOf = (rings: number[][]) => rings.map((r) => { const o: THREE.Vector2[] = []; for (let i = 0; i < r.length; i += 2) o.push(new THREE.Vector2(r[i], r[i + 1])); return o })
  const slabs = h.slabs.map((a) => ({ a, pts: ringsOf(a[8]) })), gone = new Set<(typeof slabs)[number]>(), town = makeTown(set, group, keep)
  // Where the map has the real building and it stands clear of the road, it replaces the rough measured blocks in the same spot.
  /** The Sphere beside the road in Las Vegas: a ball of light 157 m wide. */
  const sphere = (x: number, y: number, z: number, tall: number) => {
    const face = keep(draw(1024, 512, (g) => { const q = g.createLinearGradient(0, 0, 0, 512); q.addColorStop(0, '#1b2cff'); q.addColorStop(0.45, '#8a1fe0'); q.addColorStop(0.75, '#ff3c6a'); q.addColorStop(1, '#ffb02e'); g.fillStyle = q; g.fillRect(0, 0, 1024, 512); for (let i = 0; i < 90; i++) { g.strokeStyle = `rgba(255,255,255,${0.05 + rand(i) * 0.12})`; g.lineWidth = 2 + rand(i + 0.3) * 12; g.beginPath(); for (let a = 0; a <= 1024; a += 32) g.lineTo(a, rand(i + 0.6) * 512 + Math.sin((a / 1024) * 6.283 * (1 + (i % 3)) + i) * 42); g.stroke() } }))
    const r = 78.5, ball = new THREE.Mesh(keep(new THREE.SphereGeometry(r, 64, 40)), clear(keep(new THREE.MeshStandardMaterial({ color: '#000000', emissive: '#ffffff', emissiveMap: face, emissiveIntensity: 0.95, roughness: 0.6 })), 0.1)); ball.position.set(x, y + tall - r, z); group.add(ball)
  }
  for (const b of land.houses) {
    if (b.d < 15 || b.d > 420) continue
    const in_ = slabs.filter(({ a }) => Math.hypot(a[7][0] - b.ring[0].x, a[7][1] - b.ring[0].y) < 160 && inside(b.ring, a[7][0], a[7][1]))
    if (in_.some(({ a }) => a[0] === 1 || a[2] > 0)) continue // stands and bridges keep their measured shape
    in_.forEach((q) => gone.add(q))
    if (id === 'las-vegas' && b.h > 80) { const o = boxOf(b.ring)!; if (o.b > 55 && o.b / o.a > 0.9) { sphere(o.x, land.height(o.x, o.y), o.y, b.h); continue } }
    const foot = Math.min(...b.ring.map((q) => land.height(q.x, q.y))), low = in_.reduce((m, { a }) => Math.max(m, a[7][2]), -Infinity)
    town.add(b.ring, foot, Math.max(b.h, Math.min(low - foot, 90)), b.n)
  }
  // Boats: each stack of decks on the water becomes one hull of the same length.
  const boats: number[][] = [], wet = (x: number, z: number) => { const i = Math.round((x - h.land.x) / h.land.q), j = Math.round((z - h.land.z) / h.land.q); return i >= 0 && j >= 0 && i < CW && j < CH && pal[data.cover[i * CH + j]]?.[0] === 3 }
  for (const q of slabs.filter(({ a }) => !a[2] && a[0] !== 1).map((q) => ({ q, b: boxOf(q.pts[0]) })).sort((a, b) => (b.b?.a ?? 0) - (a.b?.a ?? 0))) {
    const { a, pts } = q.q, b = q.b; if (!b || gone.has(q.q) || !wet(a[7][0], a[7][1])) continue
    const sea = landY(a[7][0], a[7][1]); if (boats.some((o) => Math.hypot(o[0] - b.x, o[2] - b.y) < o[4] * 0.42)) { gone.add(q.q); continue }
    if (b.a > 2.2 && b.a < 48 && b.b / b.a < 0.62 && b.b / b.a > 0.1 && a[7][2] - sea > 0.7 && Math.abs(THREE.ShapeUtils.area(pts[0])) > b.area * 0.5) { gone.add(q.q); boats.push([b.x, sea, b.y, Math.atan2(b.ux, b.uy) + (rand(b.x) > 0.5 ? Math.PI : 0), b.a * 2]) }
  }
  if (id === 'monaco') for (let i = 0; i < 4000 && boats.length < 230; i++) { // race week fills the bay with boats at anchor
    const a = i % n, g = rand(i) > 0.5 ? 1 : -1, l = 60 + rand(i + 0.3) * 330, x = p.x[a] + p.nx[a] * g * l, z = p.z[a] + p.nz[a] * g * l, long = 12 + rand(i + 0.6) ** 2 * 46
    if (set.near(x, z) > 48 && [[0, 0], [long, 0], [-long, 0], [0, long], [0, -long]].every(([u, v]) => land.kindAt(x + u, z + v) === 'water') && boats.every((o) => Math.hypot(o[0] - x, o[2] - z) > (o[4] + long) * 0.62)) boats.push([x, land.height(x, z), z, 0.6 + rand(i + 0.8) * 0.7, long])
  }
  moorBoats(set, group, keep, boats)
  const glassy = new THREE.Color('#1c252c')
  for (const q of slabs) {
    if (gone.has(q)) continue
    const { a: [kind, onGround, , tc, sc, base, [ax, az], [mx, mz, my], , tall], pts } = q
    if (kind === 2 && !tall && pts[0].length === 4) { // a vehicle: painted body, dark glass and a roof, instead of a plain box
      const b = boxOf(pts[0]), up = my - base
      if (b && b.a < 9 && b.b < 2 && up > 0.9 && up < 4.5) {
        const van = up > 2.1, at4 = (s0: number, s1: number, t: number, y: number): V[] => [[s0, -t], [s1, -t], [s1, t], [s0, t]].map(([s, w]) => [b.x + b.ux * s - b.uy * w, y, b.y + b.uy * s + b.ux * w])
        const box = (s0: number, s1: number, t: number, y0: number, y1: number, side: THREE.Color, top: THREE.Color, inset = 0) => { const A = at4(s0, s1, t, y0), B = at4(s0 + inset, s1 - inset, t - inset * 0.5, y1); for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; quad(plain, A[i], A[j], B[j], B[i], side) } quad(plain, B[0], B[1], B[2], B[3], top) }
        const paint = tone[tc], mid = base + up * (van ? 0.45 : 0.58)
        box(-b.a, b.a, b.b, base + 0.25, mid, paint, paint)
        if (van) { box(-b.a, b.a * 0.62, b.b, mid, my, paint, paint); box(b.a * 0.62, b.a * 0.96, b.b * 0.94, mid, my - 0.15, glassy, paint, 0.12) } else { box(-b.a * 0.72, b.a * 0.42, b.b * 0.92, mid, my - 0.04, glassy, paint, 0.35) }
        continue
      }
    }
    if (kind === 3 && onGround && !q.a[2] && !tall && Math.hypot(ax, az) < 0.06 && my - base > 3) { town.add(pts[0], base, my - base, mx + mz); continue }
    const high = new Map<THREE.Vector2, number>(); if (tall) pts.forEach((q, i) => q.forEach((w, j) => high.set(w, tall[i][j])))
    const stands = onGround && !(kind === 1 && my - base > 12 && ((Math.hypot(ax, az) < 0.06 && !tall) || Math.abs(THREE.ShapeUtils.area(pts[0])) < 200)) // a level sheet or a small fitting high over the seats hangs there, it is not a tower
    if (THREE.ShapeUtils.area(pts[0]) < 0) pts[0].reverse(); for (const q of pts.slice(1)) if (THREE.ShapeUtils.area(q) > 0) q.reverse()
    const y = (q: THREE.Vector2) => high.get(q) ?? my + ax * (q.x - mx) + az * (q.y - mz), slope = Math.hypot(ax, az), rows = kind === 1 && (slope > 0.12 || !!tall)
    let edge = new THREE.Vector2(1, 0), far = 0 // rows of seats run along the slope's level lines, or along the longest side of a stand that bends
    if (rows && slope <= 0.12) pts[0].forEach((q, i) => { const w = pts[0][(i + 1) % pts[0].length], l = q.distanceTo(w); if (l > far) { far = l; edge = w.clone().sub(q).divideScalar(l) } })
    const lean = slope > (rows ? 0.12 : 0.02), ux = lean ? -az / slope : edge.x, uz = lean ? ax / slope : edge.y, all = pts.flat(), m = rows ? crowdM : kind === 0 && (!stands || Math.abs(THREE.ShapeUtils.area(pts[0])) > 150) ? roofM : kind === 3 ? roofM : plain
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
  const tr = data.trees, wood: number[][] = land.woods(104)
  for (let i = 0; i < tr.length; i += 5) {
    if (lite && i % 10 && tr.length > 20000) continue
    const x = tr[i] / 4, z = tr[i + 1] / 4, tall = tr[i + 3] / 10, wide = Math.max(tr[i + 4] / 10, tall * 0.45), slim = wide < tall * 0.62, palm = tall > 3.5 && tall < 16 && rand(i + 7) < set.palms
    wood.push([palm ? 2 : tall < 3.5 ? 0 : slim ? (rand(i + 1) > 0.5 && !set.palms ? 1 : 3) : 0, x, Math.min(tr[i + 2] / 10, land.height(x, z) + 0.4) - 0.2, z, tall * 1.04, palm ? Math.max(wide, tall * 0.75) : wide])
  }
  plantTrees(set, group, keep, wood, h.leaf)
  town.done()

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
  const slopeAt = (u: number) => cubic(slope, u)
  const { here, update, use, flaps, film } = makeDriver({ run, model, sun, SUN, ds, lineAt, bend: (u) => cubic(p.lk, u), slope: slopeAt, city: street })
  const go: typeof update = (t, dt, spin, cam, wide) => { const r = update(t, dt, spin, cam, wide); set.aim(model.car, cam, dt); return r }
  return { group, model, lineAt, slopeAt, sides, use, flaps, film, run, real, measured: true, path: p, line, kerbs: h.kerbs.length, here, update: go, dispose() { bin.forEach((x) => x.dispose()) } }
}
