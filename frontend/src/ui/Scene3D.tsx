'use client'
import { MutableRefObject, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import type { LapFile, RealLap } from '../lib/lap'
import type { Picked } from '../lib/fit'
import type { LapWorld } from '../lib/lapWorld'
import { plate } from '../lib/tag'
import { Kind, kinds, Layers, middle, NAME, paintZones, SECTOR, spans, thirds, Zones, ZONE, zonesOf } from '../lib/zones'
import GhostPicker from './GhostPicker'
import LapHud, { LapControl, Ticks } from './LapHud'

type Data = {
  size: number; grid: number; h: number[]; water: number | null
  track: [number, number, number][]; buildings: number[][]
  /** Roofs, bridges and towers with air underneath: height, ground, underside, then the outline. */
  over?: number[][]
}

const W = 10 // the model is ten units across
const LIFT = 1 // heights are true to scale
const rand = (n: number) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x) }
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)

/** The ground picture: real colours from space, sharpened with roads, woods and water from the map. */
function paint(img: HTMLImageElement, shot: HTMLImageElement | null) {
  const S = img.width, sheet = () => { const c = document.createElement('canvas'); c.width = c.height = S; return c }
  const c = sheet(), g = c.getContext('2d', { willReadFrequently: true })!
  g.drawImage(img, 0, 0)
  const d = g.getImageData(0, 0, S, S), raw = new Uint8ClampedArray(d.data)
  let real: Uint8ClampedArray | null = null
  if (shot) { g.imageSmoothingQuality = 'high'; g.drawImage(shot, 0, 0, S, S); real = g.getImageData(0, 0, S, S).data }
  for (let i = 0; i < raw.length; i += 4) {
    const n = (rand(i) - 0.5) * 7, woods = raw[i + 1] > 210, water = raw[i + 2] > 120, road = raw[i]
    let col = water ? [22, 52, 70] : woods ? [44, 62, 42] : raw[i + 1] > 90 ? [78, 96, 66] : [104, 102, 92]
    if (real) {
      const grey = (real[i] + real[i + 1] + real[i + 2]) / 3
      // Lift the dark satellite tones a little, and keep the colour of each place.
      if (water) col = [20 + real[i] * 0.1, 46 + real[i + 1] * 0.16, 62 + real[i + 2] * 0.18]
      else {
        // Bare desert is blown out to white in the picture, so bright ground settles on the colour of sand.
        const lit = 16 + 138 * (1 - Math.exp(-grey / 120)), f = lit / Math.max(8, grey), dry = THREE.MathUtils.smoothstep(grey, 150, 235)
        for (let k = 0; k < 3; k++) col[k] = (lit + (real[i + k] - grey) * f * 0.95) * (1 + dry * [0.06, -0.03, -0.2][k]) * (woods ? 0.72 : 1)
      }
    }
    if (road > 80 && !water) { const f = road > 200 ? 0.72 : 0.5; col = col.map((v, k) => v + ([126, 127, 128][k] - v) * f) }
    for (let k = 0; k < 3; k++) d.data[i + k] = col[k] + (water ? n * 0.3 : n)
    d.data[i + 3] = 255
  }
  g.putImageData(d, 0, 0)
  const out = sheet(), b = out.getContext('2d')!
  b.filter = 'blur(.6px)'; b.drawImage(c, 0, 0)
  return { canvas: out, raw, size: S }
}

const image = (src: string) => new Promise<HTMLImageElement>((ok, no) => {
  const i = new Image()
  i.onload = () => ok(i); i.onerror = no; i.src = src
})

// Everything in the aerial view dissolves into the page colour before the edge of the map.
// Built-in materials share their fog code, so the fade goes there. Only this scene uses fog this far out.
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\nvarying float vFogDepth; varying vec2 vAway;\n#endif'
THREE.ShaderChunk.fog_vertex = `#ifdef USE_FOG
  vFogDepth = - mvPosition.z; vec4 fw = vec4(transformed, 1.);
  #ifdef USE_INSTANCING
  fw = instanceMatrix * fw;
  #endif
  vAway = (modelMatrix * fw).xz;
#endif`
THREE.ShaderChunk.fog_pars_fragment = '#ifdef USE_FOG\nuniform vec3 fogColor; varying float vFogDepth; varying vec2 vAway;\n#ifdef FOG_EXP2\nuniform float fogDensity;\n#else\nuniform float fogNear; uniform float fogFar;\n#endif\n#endif'
THREE.ShaderChunk.fog_fragment = `#ifdef USE_FOG
  #ifdef FOG_EXP2
  float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
  float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  if (fogFar < 100.) { vec2 e = abs(vAway) / 5.; float r = pow(pow(e.x, 3.) + pow(e.y, 3.), 1. / 3.) + sin(vAway.x * 2.3) * sin(vAway.y * 1.9) * .025; fogFactor = max(fogFactor, smoothstep(.7, .985, r)); }
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`

/** Phones and small tablets: fewer trees, smaller shadows, fewer pixels. */
const isLite = () => Math.min(screen.width, screen.height) < 820 || (navigator.hardwareConcurrency || 8) <= 4

function make(el: HTMLElement, s: Data, img: HTMLImageElement, shot: HTMLImageElement | null, still: boolean) {
  const lite = isLite()
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
  renderer.debug.checkShaderErrors = process.env.NODE_ENV !== 'production'
  const sharp = Math.min(devicePixelRatio, lite ? 1.5 : 1.75)
  renderer.setPixelRatio(sharp)
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  el.appendChild(renderer.domElement)

  const bg = new THREE.Color('#0f1010')
  const scene = new THREE.Scene()
  scene.background = bg
  scene.fog = new THREE.Fog(bg, 11, 24)
  const cam = new THREE.PerspectiveCamera(34, 1, 0.25, 60)
  const k = W / s.size, N = s.grid
  const low = Math.min(...s.h)
  const Y = (dm: number) => ((dm - low) / 10) * k * LIFT
  const bin: { dispose(): void }[] = []
  const keep = <T extends { dispose(): void }>(x: T) => (bin.push(x), x)

  scene.add(new THREE.HemisphereLight('#dfe8ee', '#2b2927', 1.25))
  const sun = new THREE.DirectionalLight('#fff1dc', 2.5)
  sun.position.set(-7, 7.5, -4)
  sun.castShadow = true
  sun.shadow.mapSize.setScalar(lite ? 1024 : 2048)
  Object.assign(sun.shadow.camera, { left: -7.5, right: 7.5, top: 7.5, bottom: -7.5, near: 1, far: 24 })
  sun.shadow.bias = -0.0006
  scene.add(sun, sun.target)
  const air = scene

  // ---- ground
  const pic = paint(img, shot)
  const tex = keep(new THREE.CanvasTexture(pic.canvas))
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  const land = keep(new THREE.PlaneGeometry(W, W, N - 1, N - 1))
  land.rotateX(-Math.PI / 2)
  const lp = land.attributes.position
  // The map sinks and flattens towards its faded rim, so nothing dark stands in front of the lit part.
  const rim = (x: number, z: number) => { const e = (Math.abs(x) / 5) ** 3 + (Math.abs(z) / 5) ** 3; return THREE.MathUtils.smoothstep(Math.cbrt(e), 0.66, 0.93) }
  const curve = new THREE.CatmullRomCurve3(s.track.map(([x, y, z]) => new THREE.Vector3(x * k, Y(y * 10 + low) + 0.012, z * k)), true)
  const T = Math.min(2400, s.track.length * 3), path = curve.getPoints(T).slice(0, T)
  const floor = Math.min(...path.map((p) => p.y)) - 0.05
  const level = (y: number, x: number, z: number) => { const f = rim(x, z); return y > floor ? y + (floor - y) * f : y }
  // Ground under the track stays below it, however coarse the height grid is.
  const cell = W / (N - 1), under = new Float32Array(N * N).fill(Infinity)
  for (const q of path) {
    const gx = (q.x / W + 0.5) * (N - 1), gz = (q.z / W + 0.5) * (N - 1), reach = Math.max(1.5, 0.05 / cell + 1)
    for (let a = Math.ceil(gz - reach); a <= gz + reach; a++) for (let b = Math.ceil(gx - reach); b <= gx + reach; b++) if (a >= 0 && b >= 0 && a < N && b < N) under[a * N + b] = Math.min(under[a * N + b], q.y - 0.014)
  }
  land.setAttribute('real', new THREE.Float32BufferAttribute(s.h.map(Y), 1)) // true height, for the height lines
  for (let i = 0; i < s.h.length; i++) lp.setY(i, Math.min(level(Y(s.h[i]), lp.getX(i), lp.getZ(i)), under[i]))
  land.computeVertexNormals()
  const landMat = keep(new THREE.MeshLambertMaterial({ map: tex }))
  landMat.onBeforeCompile = (sh) => {
    // Thin height lines, like a survey map.
    sh.vertexShader = 'attribute float real; varying float vH;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvH = real;')
    sh.fragmentShader = 'varying float vH;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      { float q = vH / ${(5 * k * LIFT).toFixed(5)}; float w = fwidth(q); float l = 1. - smoothstep(0., 1.3, abs(fract(q - .5) - .5) / max(w, 1e-4));
        diffuseColor.rgb += l * .055 * (1. - smoothstep(.12, .42, w)); }`)
  }
  const ground = new THREE.Mesh(land, landMat)
  ground.receiveShadow = true
  scene.add(ground)

  // ---- buildings, grown out of the ground from the middle outwards
  const pos: number[] = [], col: number[] = [], foot: number[] = [], wait: number[] = []
  const grow = { value: still ? 2 : 0 }
  const put = (x: number, y: number, z: number, b: number, d: number, c: number) => { pos.push(x, y, z); foot.push(b); wait.push(d); col.push(c, c, c * 1.015) }
  const block = (b: number[], n: number, head: number) => {
    const ring: THREE.Vector2[] = [], low = head > 2 ? (b[2] / 2) * k : 0
    for (let i = head; i < b.length; i += 2) ring.push(new THREE.Vector2((b[i] / 2) * k, (b[i + 1] / 2) * k))
    if (THREE.ShapeUtils.area(ring) < 0) ring.reverse()
    const away = rim(ring[0].x, ring[0].y), foot0 = level(Y(b[1] + low), ring[0].x, ring[0].y)
    if (away > 0.96) return
    // A hair of difference in height keeps roofs of touching buildings from flickering.
    const y0 = head > 2 ? foot0 + low : foot0 - 0.02, y1 = foot0 + (b[0] / 2) * k * (1 - away) + rand(n + 3) * 0.002
    const d = Math.min(1, Math.hypot(ring[0].x, ring[0].y) / 6.5) * 0.8 + rand(n) * 0.2
    const c = 0.34 + rand(n + 9) * 0.2
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]
      for (const [v, y] of [[p, y0], [p, y1], [q, y0], [q, y0], [p, y1], [q, y1]] as [THREE.Vector2, number][]) put(v.x, y, v.y, y0, d, c * (y === y0 ? 0.62 : 0.9))
    })
    for (const f of THREE.ShapeUtils.triangulateShape(ring, [])) for (const i of [f[0], f[2], f[1]]) put(ring[i].x, y1, ring[i].y, y0, d, c * 1.12)
    if (head > 2) for (const f of THREE.ShapeUtils.triangulateShape(ring, [])) for (const i of f) put(ring[i].x, y0, ring[i].y, y0, d, c * 0.5)
  }
  s.buildings.forEach((b, n) => block(b, n, 2)); s.over?.forEach((b, n) => block(b, n + 5000, 3))
  if (pos.length) {
    const geo = keep(new THREE.BufferGeometry())
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
    geo.setAttribute('foot', new THREE.Float32BufferAttribute(foot, 1))
    geo.setAttribute('wait', new THREE.Float32BufferAttribute(wait, 1))
    geo.computeVertexNormals()
    const rise = (sh: { vertexShader: string; uniforms: Record<string, unknown> }) => {
      sh.uniforms.grow = grow
      sh.vertexShader = 'uniform float grow; attribute float foot; attribute float wait;\n' + sh.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\nfloat g = clamp((grow - wait) * 3., 0., 1.); g = 1. - pow(1. - g, 3.); transformed.y = foot + (position.y - foot) * g;')
    }
    const mat = keep(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }))
    mat.onBeforeCompile = rise
    const depth = keep(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide }))
    depth.onBeforeCompile = rise
    const city = new THREE.Mesh(geo, mat)
    city.castShadow = city.receiveShadow = true
    city.customDepthMaterial = depth
    scene.add(city)
  }

  // ---- trees wherever the map says woods
  const hAt = (x: number, z: number) => {
    const gx = Math.min(N - 1.001, Math.max(0, (x / W + 0.5) * (N - 1))), gz = Math.min(N - 1.001, Math.max(0, (z / W + 0.5) * (N - 1)))
    const i = Math.floor(gz), j = Math.floor(gx), u = gx - j, v = gz - i
    return Y((s.h[i * N + j] * (1 - u) + s.h[i * N + j + 1] * u) * (1 - v) + (s.h[(i + 1) * N + j] * (1 - u) + s.h[(i + 1) * N + j + 1] * u) * v)
  }
  const spots: [number, number][] = []
  for (let n = 0; n < 26000 && spots.length < (lite ? 2000 : 5000); n++) {
    const u = rand(n * 2 + 1), v = rand(n * 2 + 2)
    const i = (Math.floor(v * pic.size) * pic.size + Math.floor(u * pic.size)) * 4
    if (pic.raw[i] < 60 && pic.raw[i + 1] > 210 && rim((u - 0.5) * W, (v - 0.5) * W) < 0.9) spots.push([(u - 0.5) * W, (v - 0.5) * W])
  }
  if (spots.length) {
    const t = Math.max(0.022, 13 * k)
    const cone = keep(new THREE.ConeGeometry(t * 0.42, t * 1.25, 5))
    cone.translate(0, t * 0.6, 0)
    const wood = keep(new THREE.InstancedMesh(cone, keep(new THREE.MeshLambertMaterial({ color: '#ffffff' })), spots.length))
    const m = new THREE.Matrix4(), c = new THREE.Color()
    spots.forEach(([x, z], i) => {
      const f = (0.7 + rand(i) * 0.7) * (1 - rim(x, z) * 0.8)
      m.makeScale(f, f, f).setPosition(x, level(hAt(x, z), x, z), z)
      wood.setMatrixAt(i, m)
      wood.setColorAt(i, c.setRGB(0.12 + rand(i + 5) * 0.05, 0.19 + rand(i + 7) * 0.07, 0.13))
    })
    wood.castShadow = true
    scene.add(wood)
  }

  // ---- the track: red ribbon, pale edge, soft glow, and a light that laps it
  const draw = { value: still ? 2 : 0 }, lap = { value: 0 }
  const px = { value: 0.002 }
  // Zones and sectors, as shares of the way round this model. All ribbons read the same values.
  const lay = { zs: { value: Array.from({ length: 6 }, () => new THREE.Vector2(-1, -1)) }, secs: { value: new THREE.Vector3(0, 0.3, 0.6) }, zOn: { value: 0 }, sOn: { value: 0 } }
  const KEY = `      uniform vec2 zs[6]; uniform vec3 secs; uniform float zOn, sOn;
      bool in2(float x, vec2 z) { return z.x >= 0. && (z.x <= z.y ? x >= z.x && x < z.y : x >= z.x || x < z.y); }
      vec3 tone(float x) { vec3 c = in2(x, secs.xy) ? vec3(1., .19, .125) : in2(x, secs.yz) ? vec3(.2, .68, 1.) : vec3(1., .78, .04); return mix(vec3(1., .13, .07), c, sOn); }`
  /** `half` in world units; `least` in pixels, so the road stays readable from far away and has its true width up close. */
  const ribbon = (half: number, least: number, up: number, frag: string, blend = false, through = false, order = 2) => {
    const p: number[] = [], out: number[] = [], uv: number[] = [], ix: number[] = []
    for (let i = 0; i <= T; i++) {
      const a = path[(i - 1 + T) % T], b = path[(i + 1) % T], c = path[i % T]
      const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1
      for (const o of [1, -1]) { p.push(c.x, c.y + up, c.z); out.push((-dz / l) * o, (dx / l) * o); uv.push(i / T, (1 - o) / 2) }
      if (i < T) ix.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3)
    }
    const g = keep(new THREE.BufferGeometry())
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
    g.setAttribute('side', new THREE.Float32BufferAttribute(out, 2))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    g.setIndex(ix)
    const mat = keep(new THREE.ShaderMaterial({
      uniforms: { draw, lap, px, ...lay }, side: THREE.DoubleSide, transparent: true, depthWrite: !blend && !through, depthTest: !through,
      // Win against the ground right beneath, even seen from a low angle.
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -12,
      // Keep the brighter of glow and ground, so overlaps in tight corners do not add up.
      ...(blend ? { blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor } : {}),
      vertexShader: `uniform float px; attribute vec2 side; varying vec2 u;
        void main(){ u = uv; vec4 m = modelViewMatrix * vec4(position, 1.); float w = max(${half.toFixed(5)}, ${least.toFixed(2)} * px * -m.z);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position + vec3(side.x, 0., side.y) * w, 1.); }`,
      fragmentShader: `uniform float draw; uniform float lap; varying vec2 u; ${KEY}
        void main(){ if (u.x > draw) discard; float tail = pow(1. - fract(lap - u.x), 26.); float head = draw < 1. ? smoothstep(draw - .03, draw, u.x) : 0.; ${frag} }`,
    }))
    const mesh = new THREE.Mesh(g, mat)
    mesh.frustumCulled = false
    mesh.renderOrder = through ? 0.5 : blend ? 1 : order
    air.add(mesh)
  }
  const w = 7.5 * k // half of a fifteen-metre road
  ribbon(w * 2.6, 9, 0.003, 'float e = 1. - abs(u.y - .5) * 2.; gl_FragColor = vec4(tone(u.x) * e * e * (.4 + tail * .6), 1.);', true)
  // Where a building stands in the way, the track still shows through, dimmer.
  ribbon(w * 0.8, 2, 0.004, 'gl_FragColor = vec4(tone(u.x), .45);', false, true)
  // Zones: a plain green line beside the road.
  ribbon(w * 2.6, 12, 0.0045, `bool on = false; for (int i = 0; i < 6; i++) on = on || in2(u.x, zs[i]); float e = (u.y - .5) * 2., q = fwidth(e), a = smoothstep(.44 - q, .44 + q, e) * (1. - smoothstep(.82 - q, .82 + q, e)); if (!on || a * zOn < .01) discard;
    gl_FragColor = vec4(.2, .93, .48, zOn * a);`, false, false, 1.5)
  // One ribbon for line and edge, so the two can never fight for the same pixel.
  ribbon(w, 3.4, 0.005, `float e = abs(u.y - .5) * 2., q = fwidth(e); float edge = smoothstep(.74 - q, .74 + q, e);
    gl_FragColor = vec4(mix(mix(tone(u.x), vec3(1., .93, .85), clamp(max(tail, head), 0., 1.)), vec3(.94, .93, .9), edge * (1. - smoothstep(.3, .9, q))), 1.);`)

  // Names over the map, and where the metres of the lap file lie on it.
  let zones: Zones | null = null, layers: Layers = { zone: null, sectors: false }, tags: { s: THREE.Sprite; of: Kind | 'sectors' }[] = [], road: ReturnType<typeof paintZones> | null = null, fileNow: LapFile | null = null
  const along = [0]; for (let i = 0; i < T; i++) along.push(along[i] + Math.hypot(path[(i + 1) % T].x - path[i].x, path[(i + 1) % T].z - path[i].z))
  const share = (m: number) => { const q = ((((zones!.start + m) / zones!.length) % 1) + 1) % 1 * along[T]; let a = 0, b = T; while (b - a > 1) { const c = (a + b) >> 1; if (along[c] <= q) a = c; else b = c } return (a + (q - along[a]) / (along[b] - along[a] || 1)) / T }
  const showZones = () => {
    if (!zones) return
    if (layers.zone) { const all = spans(zones, layers.zone); lay.zs.value.forEach((v, i) => (all[i] ? v.set(share(all[i][0]), share(all[i][1])) : v.set(-1, -1))) }
    road?.show(layers)
  }
  const putZones = (z: Zones | null, l: Layers) => {
    layers = l
    if (z !== zones) {
      zones = z; tags.forEach(({ s }) => s.removeFromParent()); tags = []
      if (z) {
        lay.secs.value.set(share(0), share(z.sectors[0]), share(z.sectors[1]))
        const tag = (text: string, color: string, solid: boolean, m: number, of: Kind | 'sectors') => {
          const s = plate(text, color, solid), f = share(m) * T, i = Math.floor(f); keep(s.material); keep(s.material.map!); s.material.sizeAttenuation = false
          s.center.set(0.5, of === 'sectors' ? -1.5 : -0.35); s.position.lerpVectors(path[i % T], path[(i + 1) % T], f - i); s.visible = false; air.add(s); tags.push({ s, of })
        }
        thirds(z).forEach((x, i) => tag(`S${i + 1}`, SECTOR[i], false, middle(x, z.length + 0.001), 'sectors'))
        for (const k of kinds(z)) spans(z, k).forEach((x, i) => tag(`${NAME[k]} ${i + 1}`, ZONE, true, middle(x, z.length), k))
      }
    }
    layRoad(); showZones()
  }
  /** The same zones on the road of the flown lap. */
  const layRoad = () => {
    if (!base || !fileNow || !zones || road) return
    road = paintZones(base, zones, fileNow); base.group.add(road.group); base.flaps(road.opens((world?.real ?? base.real)?.year ?? 2026)); stale = 3
  }

  // ---- camera
  let mode: 'air' | 'lap' = 'air', turn = 0.7, tilt = 0.72, age = still ? 99 : 0, far = 13
  let drag: { x: number; y: number } | null = null
  const eye = new THREE.Vector3(), look = new THREE.Vector3(), wantEye = new THREE.Vector3(), wantLook = new THREE.Vector3()
  const on = (f: number, out: THREE.Vector3) => {
    const q = (((f % 1) + 1) % 1) * T, i = Math.floor(q)
    return out.lerpVectors(path[i % T], path[(i + 1) % T], q - i)
  }
  const mid = new THREE.Vector3(0, path.reduce((a, p) => a + p.y, 0) / T, 0)
  const orbit = () => {
    wantEye.set(Math.sin(turn) * Math.cos(tilt) * far, mid.y + Math.sin(tilt) * far, Math.cos(turn) * Math.cos(tilt) * far)
    wantLook.copy(mid)
  }
  const tmp = new THREE.Vector3()
  const chase = (f: number, up: number, back: number) => {
    on(f - back, wantEye); on(f + 0.022, wantLook)
    wantEye.y = Math.max(wantEye.y, on(f, tmp).y) + up
  }
  const INTRO = 5.2

  // ---- the detailed lap
  let base: LapWorld | null = null, races: ReturnType<typeof import('../lib/ghost').makeRaces> | null = null
  let world: LapWorld | null = null, clock = 0, pace = 1, spin = { a: 0, t: 0 }, ticks: Ticks | null = null, stale = 0
  // The helicopter never comes closer than about 100 m, so a far near-plane keeps depth precise and lines from flickering.
  const lapCam = new THREE.PerspectiveCamera(14, 1, 12, 9000)
  const drive = (dt: number) => {
    if (!world) return
    clock += dt * pace
    const span = world.span ?? world.run.time
    if (clock > span) clock %= span
    const r = world.update(clock, dt * pace, spin, lapCam, el.clientWidth > 700)
    ticks?.forEach((f) => f(clock, r))
  }
  /** Lower the resolution a step when frames keep coming late, so motion stays smooth on slower machines. */
  let late = 0, frames = 0, scale = 1
  const pacing = (dt: number) => {
    if (dt > 0.2) return
    frames++; if (dt > 0.024) late++
    if (frames < 60) return
    if (late > 30 && scale > 0.55) { scale *= 0.84; renderer.setPixelRatio(sharp * scale) }
    frames = late = 0
  }
  /** The aerial model and the lap are separate scenes; only one is drawn. */
  const dress = (lap: boolean) => {
    renderer.toneMapping = lap ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping; renderer.toneMappingExposure = 0.84
    renderer.shadowMap.autoUpdate = lap; renderer.shadowMap.needsUpdate = true
    size()
  }
  const frame = (dt: number) => {
    age += dt
    const near = (v: { value: number }, to: number) => { v.value += (to - v.value) * (still ? 1 : 1 - Math.exp(-dt * 7)) }
    near(lay.zOn, zones && layers.zone && draw.value >= 1 ? 1 : 0); near(lay.sOn, zones && layers.sectors ? 1 : 0)
    const big = Math.max(0.58, Math.min(1, el.clientWidth / 1300)) * 0.066
    for (const { s } of tags) s.scale.set(big, big * 0.375, 1)
    for (const { s, of } of tags) s.visible = (still || age > INTRO - 1) && (of === 'sectors' ? layers.sectors : layers.zone === of)
    if (!still) {
      grow.value = Math.min(1.5, age / 2.2)
      draw.value = age > 3.8 ? 2 : 0.12 + 0.88 * ease(Math.min(1, age / 3.8))
      lap.value += dt / 11
      if (age < 3.4) renderer.shadowMap.needsUpdate = true
    }
    if (mode === 'lap') {
      // Paused with nothing being moved: keep the picture that is already there.
      if (!pace && !drag && stale <= 0) return
      stale--; drive(dt)
      if (world) renderer.render(world.group, lapCam)
      return
    } else {
      if (!drag && !still) turn += dt * 0.055
      orbit()
      if (age < INTRO) {
        // Skim along the first part of the lap, then climb away to the aerial view.
        const e = ease(age / INTRO)
        const ox = wantEye.clone(), ol = wantLook.clone()
        chase(age / 45, 1.0, 0.05)
        eye.lerpVectors(wantEye, ox, e); look.lerpVectors(wantLook, ol, e)
      } else {
        const f = still || drag ? 1 : 1 - Math.exp(-dt * 2.6)
        eye.lerp(wantEye, f); look.lerp(wantLook, f)
      }
    }
    cam.position.copy(eye); cam.lookAt(look)
    renderer.render(scene, cam)
  }

  let raf = 0, last = 0, visible = true
  const loop = (t: number) => {
    if (!visible) return
    raf = requestAnimationFrame(loop) // asked for first, so one bad frame can never stop the film
    const dt = (t - last) / 1000; last = t
    frame(Math.min(0.05, dt)); if (mode === 'lap' && pace) pacing(dt)
  }
  const down = (e: PointerEvent) => { if (mode === 'lap') { drag = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId) } else { drag = { x: e.clientX, y: e.clientY }; age = Math.max(age, INTRO); renderer.domElement.setPointerCapture(e.pointerId) } }
  const move = (e: PointerEvent) => {
    if (!drag) return
    if (mode === 'lap') { spin.a -= (e.clientX - drag.x) * 0.006; spin.t = Math.max(-1, Math.min(1, spin.t + (e.clientY - drag.y) * 0.004)); drag = { x: e.clientX, y: e.clientY }; return }
    turn -= (e.clientX - drag.x) * 0.006
    tilt = Math.min(1.45, Math.max(0.28, tilt + (e.clientY - drag.y) * 0.004))
    drag = { x: e.clientX, y: e.clientY }
    if (still) frame(0)
  }
  const up = () => { drag = null; stale = 3 }
  const cv = renderer.domElement
  cv.addEventListener('pointerdown', down); cv.addEventListener('pointermove', move)
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up)

  const size = () => {
    const { clientWidth: a, clientHeight: b } = el
    if (!a || !b) return
    renderer.setSize(a, b); stale = 3
    cam.aspect = lapCam.aspect = a / b
    // On phones the controls fill the lower half, so lift the lap picture above them.
    if (a > 860) lapCam.clearViewOffset(); else lapCam.setViewOffset(a, b, 0, b * 0.12, a, b)
    far = Math.max(11.5, 15.5 / cam.aspect); px.value = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) / b
    if (mode === 'air') { (scene.fog as THREE.Fog).near = far + 1; (scene.fog as THREE.Fog).far = far + 14 }
    // Leave room for the title: move the picture right on wide screens, up on phones.
    if (a > 900) cam.setViewOffset(a, b, -a * 0.12, 0, a, b)
    else cam.setViewOffset(a, b, 0, b * 0.1, a, b)
    cam.updateProjectionMatrix()
    if (still) { orbit(); eye.copy(wantEye); look.copy(wantLook); renderer.shadowMap.needsUpdate = true; frame(0) }
  }
  const fit = new ResizeObserver(size)
  fit.observe(el)
  const seen = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting
    cancelAnimationFrame(raf)
    if (visible && !still) { last = performance.now(); raf = requestAnimationFrame(loop) }
  })
  seen.observe(el)

  return {
    async lap(id: string, file: LapFile, street: boolean, on: Ticks) {
      if (!base) {
        const { measured } = await import('../lib/measured')
        if (measured.has(id)) base = await (await import('../lib/trackWorld')).makeTrackWorld(id, s, pic.raw, shot, file, street, lite).catch((e) => { console.error(e); return null })
        base ??= await (await import('../lib/lapWorld')).makeLapWorld(id, s, pic.raw, shot, file, street, lite)
      }
      races?.clear(); world = base; base.line.visible = true; fileNow = file; layRoad(); showZones()
      ticks = on; age = Math.max(age, INTRO); grow.value = 1.5; clock = 0; spin = { a: 0, t: 0 }; pace = 1; base.film(0)
      dress(true)
      // Have every shader and picture on the graphics card first, so nothing stutters in later.
      await renderer.compileAsync(world.group, lapCam)
      {
        const seen = new Set<THREE.Texture>()
        world.group.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m) for (const t of [...Object.values(m), ...((m.userData.pics as unknown[]) ?? [])]) if (t instanceof THREE.Texture && t.image && !seen.has(t)) { seen.add(t); renderer.initTexture(t) } })
      }
      mode = 'lap'
      return world
    },
    /** Compare laps in the loaded world. Switching the solid car keeps the moment on screen. */
    async race(laps: RealLap[], main: number, again: boolean) {
      if (!base) throw new Error('no lap world')
      const [{ makeRaces }, { liveryOf }, { ownSkin }] = await Promise.all([import('../lib/ghost'), import('../lib/livery'), import('../lib/anyCar')]), coats = await Promise.all(laps.map(liveryOf)), own = base.real
      races ??= makeRaces(base, own && !ownSkin(own) ? await liveryOf(own) : null)
      world = races.race(laps, main, coats); stale = 3
      if (road) base.flaps(road.opens(laps[main].year))
      if (!again) { clock = 0; pace = 1 }
      await renderer.compileAsync(world.group, lapCam)
      return world
    },
    air() { if (mode === 'air') return; mode = 'air'; ticks = null; if (scale < 1) { scale = 1; renderer.setPixelRatio(sharp) } dress(false) },
    zones(z: Zones | null, l: Layers) { stale = 3; putZones(z, l); if (still) frame(0) },
    set(o: LapControl) {
      stale = 3
      if (o.pace != null) pace = o.pace
      if (o.clock != null) clock = o.clock
      if (o.view != null && base) { base.film(o.view); spin = { a: 0, t: 0 } }
      if (o.line != null && world) world.line.visible = o.line
    },
    stop() {
      visible = false
      cancelAnimationFrame(raf); fit.disconnect(); seen.disconnect()
      bin.forEach((x) => x.dispose()); road?.dispose(); races?.dispose(); base?.dispose()
      renderer.dispose(); renderer.forceContextLoss(); cv.remove()
    },
  }
}

/** Buttons for what is drawn on the track. Only offers what this circuit has. */
export function LayerButtons({ z, l, put }: { z: Zones; l: Layers; put: (l: Layers) => void }) {
  return <>{kinds(z).map((k) => <button key={k} className="lay" aria-pressed={l.zone === k} onClick={() => put({ ...l, zone: l.zone === k ? null : k })} title={k === 'sm' ? 'Straight mode: where the wings open in 2026' : 'Where the rear wing could open up to 2025'}><i style={{ background: ZONE }} />{NAME[k]} zones</button>)}
    <button className="lay" aria-pressed={l.sectors} onClick={() => put({ ...l, sectors: !l.sectors })}><i className="three" />Sectors</button></>
}

export type LapLink = { world: LapWorld; zones: Zones | null; layers: Layers; ticks: MutableRefObject<Ticks>; set: (o: LapControl) => void }

/** A circuit and the real place around it, as an animated aerial model, and a lap filmed from a helicopter. */
export default function Scene3D({ id, label, street, onFail, onLap }: { id: string; label: string; street: boolean; onFail: () => void; onLap?: (l: LapLink | null) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const api = useRef<ReturnType<typeof make> | null>(null)
  const [ready, setReady] = useState(false)
  const [world, setWorld] = useState<LapWorld | null>(null)
  const [busy, setBusy] = useState(false), [err, setErr] = useState('')
  const [still, setStill] = useState(false)
  const ticks = useRef<Ticks>(new Set()), [picking, setPicking] = useState(false)
  const fail = useRef(onFail), tell = useRef(onLap)
  fail.current = onFail; tell.current = onLap
  const [zones, setZones] = useState<Zones | null>(null), [layers, setLayers] = useState<Layers>({ zone: null, sectors: false })
  useEffect(() => { let on = true; setZones(null); void zonesOf(id).then((z) => on && setZones(z)); return () => { on = false } }, [id])
  // Zones and sectors are off until someone asks for them, on every track.
  // Someone who wants zones gets the kind this circuit has.
  const have = zones ? kinds(zones) : [], shown: Layers = { zone: layers.zone && (have.includes(layers.zone) ? layers.zone : have[0] ?? null), sectors: layers.sectors }, mark = `${shown.zone}${shown.sectors}`
  useEffect(() => { if (ready) api.current?.zones(zones, shown) }, [ready, zones, mark]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (world) onLap?.({ world, ticks, set, zones, layers: shown }) }, [world, zones, mark]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = useRef((o: LapControl) => api.current?.set(o)).current

  useEffect(() => {
    let on = true
    setReady(false); setWorld(null); setErr('')
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    setStill(calm)
    Promise.all([
      fetch(`/scenes/${id}.json`).then((r) => { if (!r.ok) throw new Error('no scene'); return r.json() as Promise<Data> }),
      image(`/scenes/${id}.png`), image(`/scenes/${id}.webp`).catch(() => null),
    ]).then(([s, img, shot]) => {
      if (!on || !host.current) return
      api.current = make(host.current, s, img, shot, calm)
      setReady(true)
    }).catch(() => on && fail.current())
    return () => { on = false; api.current?.stop(); api.current = null; tell.current?.(null) }
  }, [id])

  /** Start the downloads as soon as someone reaches for the button. */
  const warm = useRef('')
  const early = () => {
    if (warm.current === id) return
    warm.current = id
    void import('../lib/lapWorld'); void fetch(`/laps/${id}.json`)
    for (const f of ['car.glb', 'sky.hdr', 'sky.webp']) void fetch('/world/' + f)
  }
  /** Show this circuit's own fastest lap or, with `picked`, those laps together. */
  const fly = async (picked?: Picked[], main = 0) => {
    const a = api.current
    if (!a || busy) return false
    setBusy(true); setErr('')
    try {
      const r = await fetch(`/laps/${id}.json`)
      if (!r.ok) throw new Error()
      let w = await a.lap(id, await r.json(), street, ticks.current)
      if (picked) {
        const { fitLaps } = await import('../lib/fit'), v = new THREE.Vector3(), { n, step } = w.path, x = new Float64Array(n), z = new Float64Array(n)
        for (let i = 0; i < n; i++) { w.lineAt(i, 0, v); x[i] = v.x; z[i] = v.z }
        const { laps } = fitLaps({ x, z, step }, w.real ? w.run.start : null, picked)
        w = await a.race(laps, main, false)
      }
      if (api.current === a) setWorld(w)
      setBusy(false)
      return true
    } catch (e) {
      console.error(e); setErr(picked && e instanceof Error && e.message.startsWith('The data for') ? e.message : 'The lap could not be loaded. Try again.')
      if (picked) { a.air(); setWorld(null); onLap?.(null) }
    }
    setBusy(false)
    return false
  }
  const lead = async (i: number) => {
    const a = api.current, all = world?.rivals
    if (!a || !all) return
    const w = await a.race(all.map((q) => q.lap), i, true)
    if (api.current === a) setWorld(w)
  }
  // Links that end in #fly start the lap straight away, and #ghosts opens the lap picker.
  useEffect(() => {
    const want = location.hash
    if (!ready || still || (want !== '#fly' && want !== '#ghosts')) return
    history.replaceState(history.state, '', location.pathname + location.search)
    if (want === '#fly') void fly(); else setPicking(true)
  }, [ready]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={'scene' + (ready ? ' ready' : '') + (world ? ' lapping' : '')}>
      <div className="view" ref={host} role="img" aria-label={world ? `A Formula 1 car driving a lap of ${label}, filmed from a helicopter` : `Aerial 3D model of ${label} and its surroundings`} />
      {ready && !world && (!still || zones) && (
        <div className="cams">
          {zones && <div className="layers">{(shown.sectors || shown.zone) && <ul aria-label="Map key">{shown.sectors && thirds(zones).map(([a, b], i) => <li key={i}><i style={{ background: SECTOR[i] }} />S{i + 1} <b>{((b - a) / 1000).toFixed(2)} km</b></li>)}{shown.zone && <li><i style={{ background: ZONE }} />{shown.zone === 'sm' ? 'Straight mode' : 'DRS'} <b>{spans(zones, shown.zone).length} {spans(zones, shown.zone).length === 1 ? 'zone' : 'zones'}</b></li>}</ul>}
            <div className="tabs" role="group" aria-label="Show on the track"><LayerButtons z={zones} l={shown} put={setLayers} /></div></div>}
          {err && <p role="alert">{err}</p>}
          {!still && <div><button className="mini" onClick={() => { early(); setPicking(true) }} disabled={busy}>Race the ghosts</button>
            <button className="slant" onClick={() => fly()} onPointerEnter={early} onFocus={early} disabled={busy}>{busy ? 'Building the track…' : 'Fly a lap'}</button></div>}
        </div>
      )}
      {picking && <GhostPicker id={id} label={label} busy={busy} error={err} onClose={() => { setPicking(false); setErr('') }} onGo={async (p, main) => { if (await fly(p, main)) setPicking(false) }} />}
      {world && <LapHud world={world} zones={zones} layers={shown} putLayers={setLayers} ticks={ticks} set={set} lead={lead} pick={() => setPicking(true)} leave={() => { api.current?.air(); setWorld(null); onLap?.(null) }} />}
      <a className="osm" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
      {!world && <a className="osm sat" href="https://s2maps.eu" target="_blank" rel="noreferrer">Sentinel-2 cloudless by EOX<span> (Copernicus data 2016 and 2017)</span></a>}
    </div>
  )
}
