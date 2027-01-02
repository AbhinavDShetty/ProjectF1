import * as THREE from 'three'
import { draw, rand } from './drawn'

/** The real place around a circuit, from public/scenes. Lengths in metres; `h` and ground heights in tenths; building outlines in half metres. */
export type Place = { size: number; grid: number; h: number[]; water: number | null; track: number[][]; buildings: number[][]; over?: number[][] }
/** Carries map metres to world metres: turn and scale as a complex number, then the shift in x, z and height. */
export type Lay = [number, number, number, number, number]
type Keep = <T extends { dispose(): void }>(x: T) => T

// ---- what each place looks like
/** Races run under floodlights, and how much daylight is left in the sky. */
const NIGHT: Record<string, number> = { bahrain: 0.1, jeddah: 0.1, lusail: 0.08, 'marina-bay': 0.1, 'las-vegas': 0.1, 'yas-marina': 0.3 }
export const DESERT = new Set(['bahrain', 'jeddah', 'lusail', 'yas-marina', 'las-vegas', 'kyalami'])
/** Share of the trees that are palms. */
const PALMS: Record<string, number> = { bahrain: 0.95, jeddah: 0.95, lusail: 0.95, 'yas-marina': 0.95, 'las-vegas': 0.75, miami: 0.85, monaco: 0.35, 'marina-bay': 0.3, sepang: 0.55, interlagos: 0.15, jacarepagua: 0.4, baku: 0.1, estoril: 0.1, catalunya: 0.08 }
/** Colours of pitched roofs on small houses. Places without an entry have flat roofs. */
const TERRA = ['#a3593b', '#b06a48', '#96503a', '#b87a58'], SLATE = ['#4a4c52', '#565354', '#5f4a42'], BROWN = ['#6d4b3c', '#7a5040', '#5b4a44']
const TILED: Record<string, string[]> = { monaco: TERRA, monza: TERRA, imola: TERRA, mugello: TERRA, catalunya: TERRA, madring: TERRA, portimao: TERRA, estoril: TERRA, 'paul-ricard': TERRA, hungaroring: TERRA, interlagos: TERRA, jacarepagua: TERRA, 'buenos-aires': TERRA, 'magny-cours': [...TERRA, ...SLATE], istanbul: TERRA, spielberg: [...BROWN, ...TERRA], 'spa-francorchamps': SLATE, nurburgring: SLATE, hockenheimring: [...TERRA, ...BROWN], zandvoort: [...TERRA, ...SLATE], silverstone: BROWN, suzuka: ['#4b5563', '#565a60', '#6a5348'], melbourne: [...TERRA, '#77797a'], montreal: SLATE, 'watkins-glen': SLATE, indianapolis: ['#5c5854', '#6b625a'], kyalami: TERRA, sirius: TERRA, sepang: TERRA }
const WARM = ['#e6d3b1', '#e9c9a4', '#dcb794', '#efe3cf', '#e3bfa2', '#d9c7a5', '#f0e9dc', '#d8a98c'], SAND = ['#d9c9ac', '#cdbb9b', '#e4dac6', '#c9b594', '#ece6da'], PLAIN = ['#d6d2c8', '#c3beb4', '#b9a998', '#a88672', '#dedad2', '#9fa3a4', '#c9c5ba']
const WALLS: Record<string, string[]> = { monaco: WARM, monza: WARM, imola: WARM, mugello: WARM, catalunya: WARM, madring: WARM, portimao: ['#f0ede6', '#e9e2d4', '#e6d3b1'], estoril: ['#f0ede6', '#e9e2d4', '#e6d3b1'], baku: SAND, bahrain: SAND, jeddah: SAND, lusail: SAND, 'yas-marina': SAND }
/** Colour of the water (linear light). Seas in hot places are clear; city rivers and ponds are not. */
const SEA: Record<string, number[]> = { monaco: [0.008, 0.06, 0.1], jeddah: [0.012, 0.13, 0.15], 'yas-marina': [0.012, 0.11, 0.13], lusail: [0.012, 0.11, 0.13], bahrain: [0.012, 0.1, 0.12], miami: [0.015, 0.09, 0.1], baku: [0.02, 0.05, 0.06], 'marina-bay': [0.02, 0.055, 0.05] }

const RIPPLE = `vec3 ripple(vec2 p, float t) { vec2 g = vec2(0.), d = vec2(.8, .6); float f = .42, a = .05;
  for (int i = 0; i < 6; i++) { float h = dot(p, d) * f + t * sqrt(f) * 1.1; g += d * a * cos(h + sin(h * .37 + float(i))); d = mat2(.737, -.676, .676, .737) * d; f *= 1.77; a *= .86; } return normalize(vec3(-g.x, 1., -g.y)); }`

/** Distance to the lap on a grid, so any place can ask how far it is from the road. */
function nearness(x: ArrayLike<number>, z: ArrayLike<number>, edge: number) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0; i < x.length; i++) { x0 = Math.min(x0, x[i]); x1 = Math.max(x1, x[i]); z0 = Math.min(z0, z[i]); z1 = Math.max(z1, z[i]) }
  x0 -= edge; z0 -= edge
  const size = Math.max(x1 - x0, z1 - z0) + edge, G = 512, q = size / (G - 1), d = new Float32Array(G * G).fill(1e6), D = Math.SQRT2
  for (let i = 0; i < x.length; i++) { // the cells right beside the line get their true distance
    const a = (x[i] - x0) / q, b = (z[i] - z0) / q
    for (let j = Math.floor(b) - 2; j <= b + 3; j++) for (let k = Math.floor(a) - 2; k <= a + 3; k++) if (j >= 0 && k >= 0 && j < G && k < G) d[j * G + k] = Math.min(d[j * G + k], Math.hypot(k - a, j - b))
  }
  const see = (i: number, j: number, k: number, w: number) => { if (j >= 0 && k >= 0 && j < G && k < G && d[j * G + k] + w < d[i]) d[i] = d[j * G + k] + w }
  for (let j = 0; j < G; j++) for (let k = 0; k < G; k++) { const i = j * G + k; see(i, j, k - 1, 1); see(i, j - 1, k, 1); see(i, j - 1, k - 1, D); see(i, j - 1, k + 1, D) }
  for (let j = G - 1; j >= 0; j--) for (let k = G - 1; k >= 0; k--) { const i = j * G + k; see(i, j, k + 1, 1); see(i, j + 1, k, 1); see(i, j + 1, k + 1, D); see(i, j + 1, k - 1, D) }
  const at = (X: number, Z: number) => {
    const a = Math.max(0, Math.min(G - 1.001, (X - x0) / q)), b = Math.max(0, Math.min(G - 1.001, (Z - z0) / q)), k = Math.floor(a), j = Math.floor(b), u = a - k, v = b - j, i = j * G + k
    return ((d[i] * (1 - u) + d[i + 1] * u) * (1 - v) + (d[i + G] * (1 - u) + d[i + G + 1] * u) * v) * q
  }
  const t = new THREE.DataTexture(Uint8Array.from(d, (v) => Math.min(255, v * q)), G, G, THREE.RedFormat); t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true
  return { at, map: t, box: new THREE.Vector3(x0, z0, size) }
}

export type Setting = ReturnType<typeof makeSetting>

/** Light, weather and the shared look of every surface. `x`, `z` are the lap in world metres. */
export function makeSetting(id: string, group: THREE.Scene, keep: Keep, lite: boolean, x: ArrayLike<number>, z: ArrayLike<number>, sky: THREE.Texture, light: THREE.Texture) {
  const sunset = NIGHT[id], night = sunset != null, near = nearness(x, z, 420); keep(near.map)
  sky.mapping = light.mapping = THREE.EquirectangularReflectionMapping
  group.environment = light
  if (night) { group.background = new THREE.Color('#070a11'); group.environmentIntensity = sunset * 1.7; group.fog = new THREE.Fog('#0a0e16', 300, 1500) }
  else { group.background = sky; group.environmentIntensity = 0.66; group.fog = new THREE.Fog(DESERT.has(id) ? '#c9c4b8' : '#b4c1cd', 300, 3000) }
  // Floodlights stand high all round the road, so at night the light falls almost straight down.
  const SUN = (night ? new THREE.Vector3(0.3, 0.93, 0.2) : new THREE.Vector3(0.55, 0.743, 0.38)).normalize(), sun = new THREE.DirectionalLight(night ? '#eef2ff' : '#fff1dc', night ? 4.8 : 3.3)
  sun.castShadow = true; sun.shadow.mapSize.setScalar(lite ? 1024 : 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05
  Object.assign(sun.shadow.camera, { left: -75, right: 75, top: 75, bottom: -75, near: 20, far: 420 })
  group.add(sun, sun.target)
  const all = {
    clock: { value: 0 }, nearMap: { value: near.map }, nearBox: { value: near.box }, dark: { value: night ? 1 : 0 }, seaTone: { value: new THREE.Vector3(...(SEA[id] ?? [0.022, 0.05, 0.05])) },
    cutA: { value: new THREE.Vector3(0, 1e6, 0) }, cutB: { value: new THREE.Vector3(1, 0, 0) }, cutD: { value: new THREE.Vector3(0, -1, 0) },
  }
  /**
   * Gives a material the look of this place. `sheen` is how much sky it mirrors. With `cut`, whatever stands more than that many metres above the car (2.3 unless given) between the
   * camera and the car is cut open, so the car stays in view in tunnels and under bridges, roofs and trees.
   * Shaders may set `gWet` to turn parts of the surface into water.
   */
  const finish = <T extends THREE.Material>(m: T, sheen: number, cut: boolean | number = false): T => {
    const was = m.onBeforeCompile, key = Object.hasOwn(m, 'customProgramCacheKey') ? m.customProgramCacheKey() : was.toString(), glossy = (m as unknown as THREE.MeshStandardMaterial).isMeshStandardMaterial
    m.onBeforeCompile = (s, r) => {
      was.call(m, s, r); Object.assign(s.uniforms, all, { sheen0: { value: sheen } })
      s.vertexShader = 'varying vec3 vWp;\n' + s.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
        { vec4 wq = vec4(transformed, 1.);
        #ifdef USE_INSTANCING
        wq = instanceMatrix * wq;
        #endif
        vWp = (modelMatrix * wq).xyz; }`)
      s.fragmentShader = `varying vec3 vWp; uniform float sheen0, clock, dark; uniform sampler2D nearMap; uniform vec3 nearBox, cutA, cutB, cutD, seaTone; float gWet = 0., gRim = 1.;\n${RIPPLE}\n` + s.fragmentShader
        .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n' + (cut ? `if (vWp.y > cutA.y + ${(cut === true ? 2.3 : cut).toFixed(1)}) { vec3 q = vWp - cutA; float h = dot(q, cutD); if (h < -2.) { q -= cutD * h; float r = length(q - cutB * clamp(dot(q, cutB) / max(.01, dot(cutB, cutB)), -.25, 1.)); if (r < 7.) discard; gRim = smoothstep(7.05, 7.3, r); } }` : ''))
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, .1, gWet);')
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nif (gWet > .01) normal = normalize(mix(normal, (viewMatrix * vec4(ripple(vWp.xz, clock), 0.)).xyz, gWet));')
        .replace('#include <aomap_fragment>', `#include <aomap_fragment>
          float lit = mix(1., mix(.035, 1., 1. - smoothstep(26., 100., texture2D(nearMap, (vWp.xz - nearBox.xy) / nearBox.z).r * 255.)), dark);
          reflectedLight.directDiffuse *= lit * gRim; reflectedLight.indirectDiffuse *= mix(.55, 1., lit) * gRim;${glossy ? `
          reflectedLight.directSpecular *= mix(sheen0, .55, gWet) * lit; reflectedLight.directSpecular = mix(reflectedLight.directSpecular, min(reflectedLight.directSpecular, vec3(.16)), gWet); reflectedLight.indirectSpecular *= mix(sheen0, 1., gWet) * gRim; reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, min(reflectedLight.indirectSpecular, vec3(.13)), gWet);` : ''}`)
    }
    m.customProgramCacheKey = () => `${key}|${id in NIGHT}|set${cut}${glossy}`
    return m
  }
  const d = new THREE.Vector3(), to = new THREE.Vector3(), old = new THREE.Vector3()
  /** Called each frame with the car's place. */
  const aim = (car: THREE.Object3D, cam: THREE.Camera, dt: number) => {
    all.clock.value += dt
    cam.getWorldDirection(d); all.cutA.value.copy(car.position); all.cutD.value.copy(d)
    to.set(0, 0, 30).applyQuaternion(car.quaternion); to.addScaledVector(d, -to.dot(d))
    all.cutB.value.copy(old.lengthSq() ? old.lerp(to, dt ? 1 - Math.exp(-dt * 4) : 1) : old.copy(to))
  }
  return { id, night, lite, SUN, sun, near: near.at, finish, aim, palms: PALMS[id] ?? 0 }
}

/** Hillsides are only cut open from this height, so a steep road ahead of the car never is. */
export const HILL = 7

// ---- the ground as it is in real life
/** Colours from space, sharpened with the roads, woods and water of the map. Alpha is water. */
export function groundMap(keep: Keep, kinds: Uint8ClampedArray, shot: HTMLImageElement | null, desert: boolean) {
  const K = Math.round(Math.sqrt(kinds.length / 4)), out = new Uint8Array(K * K * 4)
  let real: Uint8ClampedArray | null = null
  if (shot) { const c = document.createElement('canvas'); c.width = c.height = K; const g = c.getContext('2d', { willReadFrequently: true })!; g.imageSmoothingQuality = 'high'; g.drawImage(shot, 0, 0, K, K); real = g.getImageData(0, 0, K, K).data }
  const WOOD = desert ? [112, 112, 74] : [52, 66, 36], GRASS = desert ? [128, 126, 82] : [88, 104, 56], OPEN = desert ? [190, 168, 132] : [128, 126, 116], ROAD = [98, 98, 100]
  for (let i = 0; i < out.length; i += 4) {
    const wet = kinds[i + 2] > 120, road = kinds[i] > 80, wood = kinds[i + 1] > 210, grass = kinds[i + 1] > 90, own = road ? ROAD : wood ? WOOD : grass ? GRASS : OPEN
    const f = road ? 0.75 : wood ? 0.6 : grass ? 0.5 : 0.15
    const grey = real ? (real[i] + real[i + 1] + real[i + 2]) / 3 : 0, gain = (26 + 158 * (1 - Math.exp(-grey / 118))) / Math.max(10, grey)
    for (let k = 0; k < 3; k++) out[i + k] = real && !wet ? Math.min(255, real[i + k] * gain) * (1 - f) + own[k] * f : own[k]
    out[i + 3] = wet ? 255 : 0
  }
  const t = keep(new THREE.DataTexture(out, K, K)); t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 8; t.needsUpdate = true
  return t
}

/** What the map says is at a place, in map metres. */
export const mapKind = (kinds: Uint8ClampedArray, S: number) => { const K = Math.round(Math.sqrt(kinds.length / 4)); return (x: number, z: number) => {
  const u = Math.floor((x / S + 0.5) * K), v = Math.floor((z / S + 0.5) * K); if (u < 0 || v < 0 || u >= K || v >= K) return 'open'
  const i = (v * K + u) * 4; return kinds[i + 2] > 120 ? 'water' : kinds[i] > 80 ? 'road' : kinds[i + 1] > 210 ? 'wood' : kinds[i + 1] > 90 ? 'grass' : 'open'
} }

/** Material for land coloured by `groundMap`, with fine grass and earth over it. */
export function landSkin(keep: Keep, set: Setting, map: THREE.Texture, fine: THREE.Texture) {
  const m = keep(new THREE.MeshStandardMaterial({ map, roughness: 1 }))
  m.onBeforeCompile = (sh) => {
    sh.uniforms.fine = { value: fine }
    sh.fragmentShader = 'uniform sampler2D fine;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
      vec4 geo = texture2D(map, vMapUv); gWet = smoothstep(.35, .65, geo.a);
      float gm = max(.001, dot(textureLod(fine, vWp.xz, 9.).rgb, vec3(.34))), g1 = dot(texture2D(fine, vWp.xz / 2.7).rgb, vec3(.34)) / gm, g2 = dot(texture2D(fine, vWp.zx / 31.).rgb, vec3(.34)) / gm;
      diffuseColor.rgb = mix(geo.rgb * mix(1., g1, .45) * mix(1., g2, .4), seaTone, gWet);`)
  }
  return set.finish(m, 0.05, HILL)
}

// ---- buildings
type Look = { wall: string; h: number }
/** Four fronts, 14 m wide and four floors (13 m) high: flats with balconies and shutters, glass offices, plain sheds, and hotel grids. `glow` draws only the lit windows. */
const fronts = (kind: number, glow: boolean) => draw(512, 512, (g) => {
  g.fillStyle = glow ? '#000' : '#e9e6df'; g.fillRect(0, 0, 512, 512)
  const pane = (x: number, y: number, w: number, h: number, n: number, p: number) => {
    if (glow) { if (rand(n * 3.1 + kind) < p * 0.8) { x += w * 0.2; w *= 0.6; y += h * 0.18; h *= 0.6; const t = rand(n + 0.5); g.fillStyle = t > 0.8 ? '#cfe2ff' : t > 0.3 ? '#ffd08a' : '#ffb35c'; g.globalAlpha = 0.35 + rand(n + 0.7) * 0.65; g.fillRect(x, y, w, h); g.globalAlpha = 1 } return }
    const q = g.createLinearGradient(x, y, x + w * 0.7, y + h), t = rand(n); q.addColorStop(0, t > 0.66 ? '#8fa6b5' : t > 0.33 ? '#56697a' : '#3d4a55'); q.addColorStop(1, '#222c34'); g.fillStyle = q; g.fillRect(x, y, w, h)
  }
  for (let y = 0; y < 4; y++) {
    const b = y * 128
    if (kind === 1) for (let x = 0; x < 8; x++) { pane(x * 64 + 2, b + 6, 60, 104, x + y * 9, 0.45); if (!glow) { g.fillStyle = '#9aa4ab'; g.fillRect(x * 64, b, 2, 128) } }
    else if (kind === 2) { if (!glow) { for (let x = 0; x < 64; x++) { g.fillStyle = x % 2 ? '#00000010' : '#ffffff18'; g.fillRect(x * 8, b, 4, 128) } g.fillStyle = '#0000001c'; g.fillRect(0, b + 122, 512, 6) } if (y === 1) for (let x = 0; x < 4; x++) pane(x * 128 + 14, b + 30, 100, 40, x + 40, 0.35) }
    else for (let x = 0; x < 4; x++) {
      const a = x * 128, n = x * 7 + y * 31 + kind * 100
      if (kind === 0) {
        pane(a + 42, b + 24, 44, 86, n, 0.4)
        if (!glow) {
          g.fillStyle = rand(n + 2) > 0.5 ? '#6f8577' : '#8b7a66'; g.fillRect(a + 22, b + 24, 18, 86); g.fillRect(a + 88, b + 24, 18, 86) // shutters
          g.fillStyle = '#00000030'; g.fillRect(a + 10, b + 112, 108, 12); g.fillStyle = '#f6f3ec'; g.fillRect(a + 10, b + 106, 108, 6)
          g.strokeStyle = '#3a3d40'; g.lineWidth = 2; for (let i = 0; i <= 12; i++) { g.beginPath(); g.moveTo(a + 12 + i * 8.7, b + 82); g.lineTo(a + 12 + i * 8.7, b + 106); g.stroke() } g.fillStyle = '#3a3d40'; g.fillRect(a + 10, b + 80, 108, 3)
        }
      } else { // deep balconies, one storey each, with a dividing wall
        pane(a + 8, b + 20, 112, 70, n, 0.5)
        if (!glow) { g.fillStyle = '#00000040'; g.fillRect(a + 8, b + 20, 112, 14); g.fillStyle = '#ffffffb0'; g.fillRect(a, b + 92, 128, 24); g.fillStyle = '#00000022'; g.fillRect(a, b + 116, 128, 12); g.fillStyle = '#d2cec6'; g.fillRect(a, b, 7, 128) }
      }
    }
    if (!glow) { g.fillStyle = '#00000012'; g.fillRect(0, b, 512, 3) }
  }
})

const inside = (r: THREE.Vector2[], x: number, y: number) => { let on = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i].y > y !== r[j].y > y && x < ((r[j].x - r[i].x) * (y - r[i].y)) / (r[j].y - r[i].y) + r[i].x) on = !on; return on }
export { inside }

/** Smallest turned rectangle round an outline: middle, direction of the long side, half length and half width. */
export function boxOf(r: THREE.Vector2[]) {
  let best: { x: number; y: number; ux: number; uy: number; a: number; b: number; area: number } | null = null
  r.forEach((p, i) => {
    const q = r[(i + 1) % r.length], l = p.distanceTo(q); if (l < 0.3) return
    const ux = (q.x - p.x) / l, uy = (q.y - p.y) / l; let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity
    for (const w of r) { const a = w.x * ux + w.y * uy, b = -w.x * uy + w.y * ux; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b) }
    const area = (a1 - a0) * (b1 - b0); if (best && area >= best.area) return
    const a = (a0 + a1) / 2, b = (b0 + b1) / 2, long = a1 - a0 >= b1 - b0
    best = { x: a * ux - b * uy, y: a * uy + b * ux, ux: long ? ux : -uy, uy: long ? uy : ux, a: Math.max(a1 - a0, b1 - b0) / 2, b: Math.min(a1 - a0, b1 - b0) / 2, area }
  })
  return best as { x: number; y: number; ux: number; uy: number; a: number; b: number; area: number } | null
}

/** Collects buildings and turns them into a few meshes. Outlines are x, z in world metres. */
export function makeTown(set: Setting, group: THREE.Object3D, keep: Keep) {
  const skins = [0, 1, 2, 3].map((k) => set.finish(keep(new THREE.MeshStandardMaterial({ map: keep(fronts(k, false)), vertexColors: true, side: THREE.DoubleSide, roughness: k === 1 ? 0.35 : 0.9, ...(set.night ? { emissiveMap: keep(fronts(k, true)), emissive: '#ffffff', emissiveIntensity: 0.7 } : {}) })), k === 1 ? 0.6 : 0.15, true))
  const tile = keep(draw(128, 128, (g) => { g.fillStyle = '#e6e2dc'; g.fillRect(0, 0, 128, 128); for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const q = g.createLinearGradient(x * 16, 0, x * 16 + 16, 0), t = rand(x + y * 9) * 40; q.addColorStop(0, '#9c9893'); q.addColorStop(0.5, `rgb(${215 + t},${212 + t},${208 + t})`); q.addColorStop(1, '#8f8b86'); g.fillStyle = q; g.fillRect(x * 16, y * 16, 16, 16); g.fillStyle = '#0003'; g.fillRect(x * 16, y * 16 + 13, 16, 3) } }))
  const felt = keep(draw(256, 256, (g) => { g.fillStyle = '#e2e0db'; g.fillRect(0, 0, 256, 256); for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(${rand(i) > 0.5 ? '255,255,255' : '60,58,54'},${rand(i + 0.2) * 0.045})`; const r = 4 + rand(i + 0.4) * 30; g.beginPath(); g.ellipse(rand(i + 0.6) * 256, rand(i + 0.8) * 256, r, r * 0.6, 0, 0, 7); g.fill() } g.strokeStyle = '#0000001c'; for (let i = 0; i < 4; i++) { g.beginPath(); g.moveTo(i * 64, 0); g.lineTo(i * 64, 256); g.stroke() } }))
  const flatM = set.finish(keep(new THREE.MeshStandardMaterial({ map: felt, vertexColors: true, side: THREE.DoubleSide, roughness: 1 })), 0.05, true), tileM = set.finish(keep(new THREE.MeshStandardMaterial({ map: tile, vertexColors: true, side: THREE.DoubleSide, roughness: 0.95 })), 0.08, true)
  type Bag = { pos: number[]; col: number[]; uv: number[] }
  const bags = new Map<THREE.Material, Map<string, Bag>>(), units: number[][] = [], c = new THREE.Color(), pals = WALLS[set.id] ?? PLAIN, roofs = TILED[set.id]
  const bag = (m: THREE.Material, x: number, z: number) => { const a = bags.get(m) ?? bags.set(m, new Map()).get(m)!, k = `${Math.floor(x / 260)},${Math.floor(z / 260)}`; return a.get(k) ?? a.set(k, { pos: [], col: [], uv: [] }).get(k)! }
  const put = (b: Bag, v: number[][], t: number[][], q: THREE.Color) => { for (const i of v.length === 3 ? [0, 1, 2] : [0, 1, 2, 0, 2, 3]) { b.pos.push(...v[i]); b.uv.push(...t[i]); b.col.push(q.r, q.g, q.b) } }

  /** One building: outline, ground below it, height and a number that fixes its looks. */
  const add = (ring: THREE.Vector2[], y0: number, h: number, n: number, opts: Partial<Look> & { skin?: number } = {}) => {
    const r = THREE.ShapeUtils.area(ring) < 0 ? [...ring].reverse() : ring, area = Math.abs(THREE.ShapeUtils.area(r)), box = boxOf(r); if (!box || area < 8) return
    const pitched = !!roofs && set.near(box.x, box.y) > 60 && h < 14 && area < 420 && area / box.area > 0.78 && box.b > 2.4, y1 = y0 + h
    const k = opts.skin ?? (h > 46 ? (rand(n + 1) > 0.45 ? 1 : 3) : area > 1600 && h < 16 ? 2 : h > 22 ? [0, 1, 3, 3][(rand(n + 1) * 4) | 0] : area > 700 ? [0, 1, 2][(rand(n + 1) * 3) | 0] : 0)
    c.set(opts.wall ?? pals[(rand(n + 2) * pals.length) | 0]).multiplyScalar(0.86 + rand(n + 3) * 0.2); if (k === 1) c.lerp(new THREE.Color('#c4ccd2'), 0.7)
    const w = bag(skins[k], r[0].x, r[0].y), shift = Math.floor(rand(n + 4) * 4) / 4, floor = Math.floor(rand(n + 5) * 4) / 4, top = y1 + (pitched ? 0 : 0.9)
    let run = 0
    r.forEach((a, i) => { const b = r[(i + 1) % r.length], l = a.distanceTo(b), u0 = run / 14 + shift, u1 = (run + Math.max(1, Math.round(l / 3.5)) * 3.5) / 14 + shift; put(w, [[a.x, y0 - 3, a.y], [b.x, y0 - 3, b.y], [b.x, top, b.y], [a.x, top, a.y]], [[u0, -3 / 13 + floor], [u1, -3 / 13 + floor], [u1, (top - y0) / 13 + floor], [u0, (top - y0) / 13 + floor]], c); run += l })
    if (pitched) { // a hipped roof with the ridge along the long side
      const { x, y, ux, uy } = box, a = box.a + 0.5, b = box.b + 0.5, up = Math.min(4, b * 0.55), e = Math.max(0, a - b), at = (s: number, t: number, q: number) => [x + ux * s - uy * t, q, y + uy * s + ux * t], o = y1 - 0.15, q = y1 + up
      c.set(roofs[(rand(n + 6) * roofs.length) | 0]).multiplyScalar(1.05 + rand(n + 7) * 0.35); const t = bag(tileM, x, y), L = Math.hypot(b, up) / 3
      for (const s of [1, -1]) { put(t, [at(-a, b * s, o), at(a, b * s, o), at(e, 0, q), at(-e, 0, q)], [[-a / 3, 0], [a / 3, 0], [e / 3, L], [-e / 3, L]], c); put(t, [at(a * s, -b, o), at(a * s, b, o), at(e * s, 0, q)], [[-b / 3, 0], [b / 3, 0], [0, L]], c) }
      return
    }
    const f = bag(flatM, r[0].x, r[0].y), t = 0.42 + rand(n + 8) * 0.3; c.setRGB(t, t * 0.99, t * 0.96)
    for (const q of THREE.ShapeUtils.triangulateShape(r, [])) put(f, [q[0], q[2], q[1]].map((i) => [r[i].x, y1, r[i].y]), [q[0], q[2], q[1]].map((i) => [r[i].x / 18, r[i].y / 18]), c)
    // Plant rooms and cooling units, so large roofs are not bare.
    if (area > 130) for (let i = 0, m = Math.min(set.lite ? 3 : 9, Math.ceil(area / 260)); i < m; i++) {
      const s = (rand(n + i * 3.3) - 0.5) * 1.5 * box.a, q = (rand(n + i * 5.1) - 0.5) * 1.5 * box.b, x = box.x + box.ux * s - box.uy * q, z = box.y + box.uy * s + box.ux * q
      if (inside(r, x + 2, z) && inside(r, x - 2, z) && inside(r, x, z + 2) && inside(r, x, z - 2)) units.push([x, y1, z, i ? 1.2 + rand(n + i) * 1.8 : Math.min(5, box.b * 0.6), i ? 0.9 + rand(n + i + 0.5) : 2.6, i ? 1 + rand(n + i + 0.7) * 1.4 : Math.min(4, box.b * 0.5), Math.atan2(-box.uy, box.ux)])
    }
  }
  const done = () => {
    for (const [m, parts] of bags) for (const b of parts.values()) {
      const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2)); g.computeVertexNormals()
      const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; group.add(o)
    }
    if (units.length) {
      const o = keep(new THREE.InstancedMesh(keep(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)), set.finish(keep(new THREE.MeshStandardMaterial({ color: '#b4b6b5', roughness: 0.8 })), 0.2, true), units.length)), t = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0)
      units.forEach(([x, y, z, w, h, d, a], i) => o.setMatrixAt(i, t.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(Y, a), new THREE.Vector3(w, h, d)))); o.castShadow = o.receiveShadow = true; o.frustumCulled = false; group.add(o)
    }
  }
  return { add, done }
}

// ---- trees
/** Leaves, a palm frond and bark in one small picture. */
const leafPicture = () => { const t = draw(512, 256, (g) => {
  g.clearRect(0, 0, 512, 256)
  for (let i = 0; i < 620; i++) { // a loose clump of leaves, paler towards the top
    const a = rand(i) * 6.283, d = Math.sqrt(rand(i + 0.3)) * 112, x = 128 + Math.cos(a) * d, y = 128 + Math.sin(a) * d, s = 6 + rand(i + 0.6) * 9, l = 120 + rand(i + 0.8) * 100 + (128 - y) * 0.25
    g.fillStyle = `rgb(${l * 0.94},${l},${l * 0.82})`; g.save(); g.translate(x, y); g.rotate(rand(i + 0.9) * 6.3); g.beginPath(); g.ellipse(0, 0, s, s * 0.5, 0, 0, 7); g.fill(); g.restore()
  }
  g.lineCap = 'round' // frond: stem upwards, leaflets drooping to both sides
  for (let i = 0; i < 46; i++) { const y = 250 - i * 5.3, l = 52 * Math.sin(Math.min(1, (i + 5) / 22) * 1.57) * (1 - Math.max(0, i - 24) / 30), q = 130 + rand(i) * 90; g.strokeStyle = `rgb(${q * 0.92},${q},${q * 0.7})`; g.lineWidth = 4.4; for (const s of [-1, 1]) { g.beginPath(); g.moveTo(320, y); g.lineTo(320 + s * l, y - 22 - rand(i + s) * 8); g.stroke() } }
  g.strokeStyle = '#c9c48c'; g.lineWidth = 4; g.beginPath(); g.moveTo(320, 252); g.lineTo(320, 12); g.stroke()
  g.fillStyle = '#9a8c78'; g.fillRect(392, 0, 120, 256); for (let i = 0; i < 90; i++) { g.fillStyle = rand(i) > 0.5 ? '#7d705e' : '#b3a68f'; g.fillRect(392 + rand(i + 0.2) * 116, rand(i + 0.4) * 256, 4, 20) }
}); t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return t }

/** Shapes one metre tall and one metre wide, grown from flat cards: 0 broad, 1 conifer, 2 palm, 3 slim. */
function treeShape(kind: number, rich: boolean) {
  const pos: number[] = [], uv: number[] = [], nor: number[] = [], col: number[] = [], ix: number[] = []
  const card = (p: THREE.Vector3[], t: number[], n: THREE.Vector3, shade: number[], wood = 0) => { const b = pos.length / 3; p.forEach((v, i) => { pos.push(v.x, v.y, v.z); nor.push(n.x, n.y, n.z); const s = shade[i]; col.push(wood ? s * 1.5 : s, s, wood ? s * 1.1 : s) }); uv.push(t[0], t[1], t[2], t[1], t[2], t[3], t[0], t[3]); ix.push(b, b + 1, b + 2, b, b + 2, b + 3) }
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z), LEAF = [0.0, 0, 0.5, 1]
  const trunk = (w: number, h: number) => { for (let i = 0; i < 4; i++) { const a = (i * Math.PI) / 2, b = a + Math.PI / 2; card([V(Math.cos(a) * w, 0, Math.sin(a) * w), V(Math.cos(b) * w, 0, Math.sin(b) * w), V(Math.cos(b) * w * 0.6, h, Math.sin(b) * w * 0.6), V(Math.cos(a) * w * 0.6, h, Math.sin(a) * w * 0.6)], [0.78, 0, 0.98, 1], V(Math.cos(a + 0.78), 0.2, Math.sin(a + 0.78)), [0.6, 0.6, 0.5, 0.5], 1) } }
  const blob = (at: THREE.Vector3, out: THREE.Vector3, size: number, roll: number, shade: number) => { const side = V(out.z, 0, -out.x); if (side.lengthSq() < 0.01) side.set(1, 0, 0); side.normalize(); const up = out.clone().cross(side).normalize(), a = side.clone().multiplyScalar(Math.cos(roll)).addScaledVector(up, Math.sin(roll)).multiplyScalar(size), b = side.clone().multiplyScalar(-Math.sin(roll)).addScaledVector(up, Math.cos(roll)).multiplyScalar(size); card([at.clone().sub(a).sub(b), at.clone().add(a).sub(b), at.clone().add(a).add(b), at.clone().sub(a).add(b)], LEAF, out.clone().add(V(0, 0.55, 0)).normalize(), [shade, shade, shade, shade]) }
  if (kind === 2) {
    trunk(0.035, 0.86)
    const n = rich ? 15 : 9
    for (let i = 0; i < n; i++) { // each frond bends over in three pieces
      const a = (i / n) * 6.283 + rand(i) * 0.3, lift = i % 2 ? 0.16 : 0.02, dx = Math.cos(a), dz = Math.sin(a), sx = -dz * 0.11, sz = dx * 0.11, R = [0.02, 0.2, 0.38, 0.5], H = [0.86, 0.93 + lift * 0.5, 0.88 + lift * 0.5, 0.74 + lift * 0.4]
      for (let j = 0; j < 3; j++) card([V(dx * R[j] - sx, H[j], dz * R[j] - sz), V(dx * R[j] + sx, H[j], dz * R[j] + sz), V(dx * R[j + 1] + sx, H[j + 1], dz * R[j + 1] + sz), V(dx * R[j + 1] - sx, H[j + 1], dz * R[j + 1] - sz)], [0.515, j / 3, 0.735, (j + 1) / 3], V(dx * 0.4, 0.9, dz * 0.4).normalize(), [0.8, 0.8, 1, 1])
    }
  } else if (kind === 1) {
    trunk(0.03, 0.3)
    const T = rich ? 6 : 4
    for (let t = 0; t < T; t++) { const f = t / (T - 1), y = 0.2 + f * 0.68, r = 0.42 * (1 - f) + 0.05, n = Math.max(3, Math.round(6 - f * 3)); for (let i = 0; i < n; i++) { const a = (i / n) * 6.283 + t * 0.7, o = V(Math.cos(a), 0.75, Math.sin(a)).normalize(); blob(V(Math.cos(a) * r * 0.62, y, Math.sin(a) * r * 0.62), o, r * 0.62 + 0.035, a * 3, 0.62 + f * 0.4) } }
    blob(V(0, 0.93, 0), V(1, 0.2, 0).normalize(), 0.06, 0.78, 1)
  } else {
    trunk(0.028, 0.5)
    const n = rich ? 19 : 11, mid = kind ? 0.55 : 0.62, hy = kind ? 0.42 : 0.33
    for (let i = 0; i < n; i++) { // cards spread evenly over an egg
      const y = 1 - ((i + 0.5) / n) * 1.72, r = Math.sqrt(Math.max(0, 1 - y * y)), a = i * 2.39996 + rand(i) * 0.5, o = V(Math.cos(a) * r, y, Math.sin(a) * r), k = 0.66 + rand(i + 5) * 0.12
      blob(V(o.x * 0.5 * k, mid + o.y * hy * k, o.z * 0.5 * k), o.clone().add(V(0, 0.25, 0)).normalize(), 0.2 + rand(i + 9) * 0.06, rand(i + 3) * 6.3, 0.6 + 0.42 * (y * 0.5 + 0.5))
    }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(ix)
  return g
}

/** Plants trees, in blocks so the ones out of view cost nothing. Each is [kind, x, foot, z, height, width]. */
export function plantTrees(set: Setting, group: THREE.Object3D, keep: Keep, list: number[][], leaf = [102, 112, 58]) {
  const m = set.finish(keep(new THREE.MeshLambertMaterial({ map: keep(leafPicture()), vertexColors: true, alphaTest: 0.42, side: THREE.DoubleSide })), 0, true), was = m.onBeforeCompile, key = m.customProgramCacheKey()
  m.onBeforeCompile = (s, r) => { was.call(m, s, r); s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;') }
  m.customProgramCacheKey = () => key + 'leaf'
  // Keep the hue that was measured, within what leaves look like in sunlight.
  const own = new THREE.Color().setRGB(leaf[0] / 255, leaf[1] / 255, leaf[2] / 255, THREE.SRGBColorSpace), base = new THREE.Color('#6f8a3c').lerp(own, 0.45), dark = new THREE.Color('#4c6b36'), palm = new THREE.Color('#7f9450')
  const t = new THREE.Matrix4(), at = new THREE.Vector3(), q = new THREE.Quaternion(), size = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), c = new THREE.Color()
  for (let k = 0; k < 4; k++) {
    const some = list.filter((w) => w[0] === k); if (!some.length) continue
    const g = keep(treeShape(k, !set.lite)), blocks = new Map<string, number[][]>()
    for (const w of some) { const b = `${Math.floor(w[1] / 160)},${Math.floor(w[3] / 160)}`; (blocks.get(b) ?? blocks.set(b, []).get(b)!).push(w) }
    let n = 0
    for (const near of blocks.values()) {
      const o = keep(new THREE.InstancedMesh(g, m, near.length))
      near.forEach(([, x, y, z, h, w], i) => { o.setMatrixAt(i, t.compose(at.set(x, y, z), q.setFromAxisAngle(Y, rand(++n) * 6.3), size.set(w, h, w))); const b = 0.95 + rand(n + 0.5) * 0.5; o.setColorAt(i, c.copy(k === 1 ? dark : k === 2 ? palm : base).multiplyScalar(b).lerp(palm, rand(n + 0.7) * 0.15)) })
      o.computeBoundingSphere(); o.castShadow = true; group.add(o)
    }
  }
}

// ---- boats
/** Motor yachts and smaller boats. Each is [x, water level, z, heading, length]. */
export function moorBoats(set: Setting, group: THREE.Object3D, keep: Keep, list: number[][]) {
  if (!list.length) return
  const pos: number[] = [], col: number[] = [], W = new THREE.Color('#f4f5f4'), D = new THREE.Color('#1b242c'), T = new THREE.Color('#b98d5f'), N = new THREE.Color('#dfe3e4')
  /** A deck: outline seen from above (half widths along the length), between two heights. */
  const deck = (out: number[][], y0: number, y1: number, side: THREE.Color, top: THREE.Color, flare = 1) => {
    const ring = [...out.map(([s, w]) => [s, w]), ...[...out].reverse().filter(([, w]) => w > 0).map(([s, w]) => [s, -w])], tri = (p: number[][], c: THREE.Color) => p.forEach((v) => { pos.push(...v); col.push(c.r, c.g, c.b) })
    ring.forEach(([a, b], i) => { const [e, f] = ring[(i + 1) % ring.length], A = [b * flare, y0, a * (flare < 1 ? 0.96 : 1)], B = [f * flare, y0, e * (flare < 1 ? 0.96 : 1)], C = [f, y1, e], E = [b, y1, a]; tri([A, B, C, A, C, E], side) })
    for (const f of THREE.ShapeUtils.triangulateShape(ring.map(([a, b]) => new THREE.Vector2(a, b)), [])) tri(f.map((i) => [ring[i][1], y1, ring[i][0]]), top)
  }
  deck([[-0.5, 0.095], [-0.2, 0.115], [0.15, 0.11], [0.36, 0.065], [0.5, 0]], -0.02, 0.06, W, T, 0.7)
  deck([[-0.34, 0.085], [0.1, 0.085], [0.24, 0.045]], 0.06, 0.072, W, W); deck([[-0.32, 0.08], [0.09, 0.08], [0.22, 0.04]], 0.072, 0.092, D, D); deck([[-0.38, 0.09], [0.1, 0.088], [0.2, 0.05]], 0.092, 0.1, W, N)
  deck([[-0.2, 0.062], [0.02, 0.062], [0.11, 0.035]], 0.1, 0.122, D, D); deck([[-0.27, 0.07], [0.02, 0.068], [0.09, 0.04]], 0.122, 0.13, W, N); deck([[-0.1, 0.012], [-0.07, 0.012]], 0.13, 0.17, N, N)
  const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals()
  const o = keep(new THREE.InstancedMesh(g, set.finish(keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, side: THREE.DoubleSide, ...(set.night ? { emissive: '#8a7a5a', emissiveIntensity: 0.16 } : {}) })), 0.5, true), list.length)), t = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0)
  list.forEach(([x, y, z, a, l], i) => o.setMatrixAt(i, t.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(Y, a), new THREE.Vector3(l * 0.9, l * 0.9, l))))
  o.castShadow = o.receiveShadow = true; o.frustumCulled = false; group.add(o)
}

// ---- the country round a measured circuit
/**
 * Real hills, water, woods and buildings beyond the measured strip. `meet` gives the measured ground height, which the real
 * terrain joins smoothly. Returns what the strip itself needs: the picture of the ground, where a place lies on it, and the blended height.
 */
export function surround(set: Setting, group: THREE.Object3D, keep: Keep, place: Place, kinds: Uint8ClampedArray, shot: HTMLImageElement | null, lay: Lay, fine: THREE.Texture, meet: (x: number, z: number) => number) {
  const [ga, gb, tx, tz, up] = lay, S = place.size, N = place.grid, low = place.h.reduce((a, b) => Math.min(a, b), Infinity), k2 = ga * ga + gb * gb, desert = DESERT.has(set.id)
  const out = (x: number, z: number): [number, number] => [ga * x - gb * z + tx, gb * x + ga * z + tz], back = (X: number, Z: number): [number, number] => { const x = X - tx, z = Z - tz; return [(ga * x + gb * z) / k2, (ga * z - gb * x) / k2] }
  const real = (X: number, Z: number) => {
    const [x, z] = back(X, Z), gx = Math.min(N - 1.001, Math.max(0, (x / S + 0.5) * (N - 1))), gz = Math.min(N - 1.001, Math.max(0, (z / S + 0.5) * (N - 1))), i = Math.floor(gz), j = Math.floor(gx), u = gx - j, v = gz - i, h = (a: number, b: number) => place.h[a * N + b]
    return ((h(i, j) * (1 - u) + h(i, j + 1) * u) * (1 - v) + (h(i + 1, j) * (1 - u) + h(i + 1, j + 1) * u) * v - low) / 10 + up
  }
  const FROM = 78, TO = 125, height = (X: number, Z: number) => { const d = set.near(X, Z); if (d >= TO) return real(X, Z); const m = meet(X, Z); if (d <= FROM) return m; const f = THREE.MathUtils.smoothstep(d, FROM, TO); return m * (1 - f) + real(X, Z) * f }
  const map = groundMap(keep, kinds, shot, desert), kind = mapKind(kinds, S)
  {
    const pos = new Float32Array(N * N * 3), uv = new Float32Array(N * N * 2), far = new Float32Array(N * N), ix: number[] = []
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const q = i * N + j, [X, Z] = out((j / (N - 1) - 0.5) * S, (i / (N - 1) - 0.5) * S), d = (far[q] = set.near(X, Z))
      pos.set([X, height(X, Z) - 1.1 * (1 - THREE.MathUtils.smoothstep(d, 112, 135)), Z], q * 3); uv.set([j / (N - 1), i / (N - 1)], q * 2)
      if (i && j) { const a = q - N - 1, b = q - N, c = q - 1; if (Math.max(far[a], far[b], far[c], d) > 92) ix.push(a, c, b, b, c, q) }
    }
    const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(ix); g.computeVertexNormals()
    const o = new THREE.Mesh(g, landSkin(keep, set, map, fine)); o.receiveShadow = true; group.add(o)
  }
  /** The real buildings as outlines in world metres, with their height and how close they come to the lap. */
  const houses = place.buildings.map((b, n) => { const ring: THREE.Vector2[] = []; for (let i = 2; i < b.length; i += 2) ring.push(new THREE.Vector2(...out(b[i] / 2, b[i + 1] / 2))); let d = Infinity; ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; for (let f = 0; f < 1; f += 0.25) d = Math.min(d, set.near(p.x + (q.x - p.x) * f, p.y + (q.y - p.y) * f)) }); return { ring, h: Math.max(3, b[0] / 2), d, n } })
  /** Woods from the map, past the trees that were measured one by one. */
  const woods = (from: number) => {
    const list: number[][] = [], most = set.lite ? 2200 : 8000, palms = set.palms, tried = most * 9
    for (let i = 0; i < tried && list.length < most; i++) {
      const x = (rand(i * 2 + 0.3) - 0.5) * S, z = (rand(i * 2 + 1.3) - 0.5) * S, [X, Z] = out(x, z), d = set.near(X, Z); if (d < from || d > 420) continue
      const w = kind(x, z); if (!(w === 'wood' || (w === 'grass' && rand(i) < 0.1) || (w === 'open' && !desert && rand(i) < 0.02))) continue
      const t = rand(i + 4), k = rand(i + 6) < palms ? 2 : rand(Math.floor(X / 90) * 13 + Math.floor(Z / 90) * 7) > 0.62 && !desert ? 1 : 0, h = (k === 1 ? 15 : k === 2 ? 8.5 : 10) * (0.7 + t * 0.7)
      list.push([k, X, height(X, Z) - 0.3, Z, h, k === 1 ? h * 0.5 : h * (0.8 + rand(i + 8) * 0.3)])
    }
    return list
  }
  return { map, back: (X: number, Z: number): [number, number] => { const [x, z] = back(X, Z); return [x / S + 0.5, z / S + 0.5] }, height, houses, woods, kindAt: (X: number, Z: number) => kind(...back(X, Z)), water: place.water == null ? null : (place.water - 0) / 10 + up }
}
