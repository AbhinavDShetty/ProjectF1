import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'

/** Paint for each team: main, second, accent. Colours only, no logos. */
const PAINT: [RegExp, string, string, string][] = [
  [/mercedes/i, '#aeb4b8', '#090b0c', '#00d7b6'], [/ferrari/i, '#c40a1c', '#7d0612', '#f4f1ea'], [/mclaren/i, '#ff7200', '#101215', '#ff9a3c'],
  [/red bull/i, '#0f1d4f', '#091233', '#e0142c'], [/racing bulls|rb f1|alphatauri/i, '#eceef2', '#1634c4', '#e0142c'], [/alpine/i, '#0a4fc0', '#08183f', '#ff5fae'],
  [/aston/i, '#00594c', '#06302a', '#cedc00'], [/williams/i, '#0a35b8', '#081336', '#59c1ff'], [/haas/i, '#eeeeec', '#101112', '#e10600'],
  [/audi/i, '#b9bcc0', '#141517', '#ff2a00'], [/cadillac/i, '#f0f0ee', '#0a0a0b', '#c5a04a'], [/sauber|kick/i, '#101312', '#0a0c0b', '#00e701'],
]
export const TEAMS = ['Ferrari', 'McLaren', 'Mercedes', 'Red Bull', 'Racing Bulls', 'Alpine', 'Aston Martin', 'Williams', 'Haas', 'Audi', 'Cadillac']
const BAND: Record<string, string> = { SOFT: '#ff2a1f', MEDIUM: '#ffd012', HARD: '#f4f2ec', INTERMEDIATE: '#35c25f', WET: '#2f86ff' }

let file: Promise<THREE.Group> | null = null
const load = () => (file ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('/world/car.glb').then((g) => g.scene, (e) => { file = null; throw e }))

/** The stored model is compressed; turn it into plain metres with the nose towards +z. */
function flat(m: THREE.Mesh, turn: THREE.Matrix4) {
  const src = m.geometry, g = new THREE.BufferGeometry(), full = turn.clone().multiply(m.matrixWorld), nm = new THREE.Matrix3().getNormalMatrix(full), v = new THREE.Vector3()
  for (const k of ['position', 'normal'] as const) {
    const a = src.getAttribute(k); if (!a) continue
    const out = new Float32Array(a.count * 3)
    for (let i = 0; i < a.count; i++) { v.fromBufferAttribute(a, i); if (k === 'position') v.applyMatrix4(full); else v.applyMatrix3(nm).normalize(); v.toArray(out, i * 3) }
    g.setAttribute(k, new THREE.BufferAttribute(out, 3))
  }
  if (src.index) g.setIndex(Array.from(src.index.array))
  if (!g.getAttribute('normal')) g.computeVertexNormals()
  return g
}

/** A 2026 Formula 1 car in metres, wheels on y = 0, in a team's colours. */
export async function buildCar(team: string, color: string, tyre: string | null, num: number) {
  const scene = await load(); scene.updateMatrixWorld(true)
  const car = new THREE.Group(), body = new THREE.Group(), trash: { dispose(): void }[] = []; car.add(body)
  const keep = <T extends { dispose(): void }>(x: T) => (trash.push(x), x)
  const [, a, b, c] = PAINT.find(([r]) => r.test(team)) ?? [null, color, '#101112', '#f1efe9']
  const all = new THREE.Box3().setFromObject(scene), wing = new THREE.Box3().setFromObject(scene.getObjectByName('front-wing')!), mid = all.getCenter(new THREE.Vector3()), nose = wing.getCenter(new THREE.Vector3()).sub(mid)
  const turn = new THREE.Matrix4().makeRotationY(-Math.atan2(nose.x, nose.z)).multiply(new THREE.Matrix4().makeTranslation(-mid.x, -all.min.y, -mid.z))

  // Race number, printed by the paint shader on the nose and engine cover.
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 256 // left quarter: number, rest: wordmark
  const x = cv.getContext('2d')!; x.font = 'italic 900 190px "Archivo Variable", Arial, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#fff'; x.fillText(String(num || ''), 120, 138)
  x.font = 'italic 900 215px "Archivo Variable", Arial, sans-serif'; x.fillText('APEX', 636, 138, 720)
  const print = keep(new THREE.CanvasTexture(cv)); print.anisotropy = 8
  const lum = (h: string) => { const q = new THREE.Color(h); return q.r * 0.3 + q.g * 0.6 + q.b * 0.1 }
  const ink = lum(a) > 0.35 ? '#0b0b0c' : '#ffffff'

  const uni = { cA: { value: new THREE.Color(a) }, cB: { value: new THREE.Color(b) }, cC: { value: new THREE.Color(c) }, cI: { value: new THREE.Color(ink) }, num: { value: print }, open: { value: 0 } }
  const painted = (code: string, o: THREE.MeshPhysicalMaterialParameters) => {
    const m = keep(new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide, ...o }))
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uni)
      sh.vertexShader = 'varying vec3 vO; varying vec3 vN; uniform float open;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        vO = position; vN = normal;${o.name === 'wings' ? `
        // Active aero: the last flap of each wing turns about its front edge to lie flat.
        float ax = abs(position.x), a = 0.; vec2 piv;
        if (position.z < -2.443 && position.y > .79 && ax < .545) { a = .5 * open; piv = vec2(-2.445, .81); }
        if (position.z > 1.9 && position.z < 2.18 && ax > .2 && ax < .84) { float o = clamp((ax - .45) / .25, 0., 1.); piv = vec2(2.175, mix(.205, .285, o)); if (position.y > piv.y - .005 - (piv.x - position.z) * .1) a = .34 * open; }
        if (a > 0.) { vec2 w = transformed.zy - piv; float cs = cos(a), sn = sin(a); transformed.zy = piv + vec2(w.x * cs - w.y * sn, w.x * sn + w.y * cs); }` : ''}`)
      sh.fragmentShader = 'varying vec3 vO; varying vec3 vN; uniform vec3 cA, cB, cC, cI; uniform sampler2D num; float carbon = 0.;\n' + sh.fragmentShader
        .replace('#include <color_fragment>', `vec3 n0 = normalize(vN); float side = abs(n0.x);\n${code}\n diffuseColor.rgb = col;`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, .55, carbon);')
    }
    m.customProgramCacheKey = () => code + (o.name ?? '')
    return m
  }
  // Fine weave for bare carbon.
  const weave = 'vec2 w = floor(vO.zy * 180. + vO.xx * 180.); vec3 cf = vec3(.018 + .012 * mod(w.x + w.y, 2.));'
  const shell = painted(`${weave}
    vec3 col = cA; float px = fwidth(vO.z) + 1e-4;
    float cut = vO.z + (vO.y - .3) * 1.15 + .15; // second colour sweeps up over the rear
    col = mix(col, cB, 1. - smoothstep(-px, px, cut + .62));
    col = mix(col, cC, (1. - smoothstep(.035, .035 + px, abs(cut + .57))) );
    float tip = smoothstep(2.33, 2.33 + px, vO.z); col = mix(col, cC, tip);
    float low = 1. - smoothstep(.17, .175, vO.y); col = mix(col, cf, low); carbon = low;
    float run = n0.x > 0. ? -vO.z : vO.z; // reads left to right from either side
    vec2 p = vec2(run + (n0.x > 0. ? -.74 : 1.04), vO.y - .7) / vec2(.3, .24);
    if (side > .5 && vO.z < 0. && p == clamp(p, 0., 1.)) col = mix(col, vec3(1.), texture2D(num, vec2(p.x * .235, p.y)).r);
    vec2 t = vec2(run + (n0.x > 0. ? .2 : .5), vO.y - .385) / vec2(.62, .17);
    if (side > .5 && abs(vO.x) > .45 && t == clamp(t, 0., 1.)) col = mix(col, cI, texture2D(num, vec2(.255 + t.x * .735, t.y)).r);
    vec2 q = vec2(.5 + vO.x / .26, (1.78 - vO.z) / .3);
    if (n0.y > .4 && q == clamp(q, 0., 1.)) col = mix(col, cI, texture2D(num, vec2(q.x * .235, q.y)).r);`, { roughness: 0.3, metalness: 0.15, clearcoat: 1, clearcoatRoughness: 0.06 })
  const wings = painted(`${weave} vec3 col = cf; carbon = 1.;
    if (vO.z > 0.) { float up = step(.2, vO.y) ; if (up > .5) { col = cA; carbon = 0.; } if (abs(vO.x) > .86) { col = cB; carbon = 0.; } }
    else { if (abs(vO.x) > .47 && vO.y > .42) { col = cA; carbon = 0.; } else if (vO.y > .74) { col = cB; carbon = 0.; vec2 t = vec2(.5 - vO.x / .62, (vO.y - .802) / .1); if (n0.z < -.2 && t == clamp(t, 0., 1.)) col = mix(col, vec3(1.), texture2D(num, vec2(.255 + t.x * .735, t.y)).r); } }`, { name: 'wings', roughness: 0.34, metalness: 0.1, clearcoat: 0.8, clearcoatRoughness: 0.12 })
  const floor = painted(`${weave} vec3 col = cf; carbon = 1.;`, { roughness: 0.5, metalness: 0.3 })
  // Suspension arms are bare carbon; the panels they bolt to match the bodywork.
  const arms = painted('vec3 col = vec3(.02); carbon = 1.; if (vO.z > 0. && abs(vO.x) < .27 && side > .6) { col = cA; carbon = 0.; }', { roughness: 0.4, metalness: 0.2, clearcoat: 0.6 })
  const steel = keep(new THREE.MeshStandardMaterial({ color: '#16181a', roughness: 0.42, metalness: 0.55, side: THREE.DoubleSide }))
  const metal = keep(new THREE.MeshStandardMaterial({ color: '#8b7a68', roughness: 0.3, metalness: 0.95, side: THREE.DoubleSide }))

  const spin: THREE.Object3D[] = [], steer: THREE.Object3D[] = [], hot: THREE.MeshBasicMaterial[] = [], radius: number[] = []
  const meshes: THREE.Mesh[] = []; scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh) })
  for (const m of meshes) {
    const g = keep(flat(m, turn)), name = m.name
    if (/wheel/.test(name)) {
      g.computeBoundingBox(); const ctr = g.boundingBox!.getCenter(new THREE.Vector3()), size = g.boundingBox!.getSize(new THREE.Vector3()), r = Math.max(size.y, size.z) / 2
      g.translate(-ctr.x, -ctr.y, -ctr.z)
      const hub = new THREE.Group(), wheel = new THREE.Group(), out = Math.sign(ctr.x); hub.position.copy(ctr); hub.add(wheel); car.add(hub)
      const band = new THREE.Color(BAND[tyre ?? ''] ?? BAND.SOFT), rgb = `vec3(${band.r.toFixed(3)}, ${band.g.toFixed(3)}, ${band.b.toFixed(3)})`
      const rub = painted(`float rr = length(vO.yz) / ${r.toFixed(4)}; float ang = atan(vO.z, vO.y);
        vec3 col = vec3(.022); carbon = 1.; float outer = step(0., vO.x * ${out.toFixed(1)});
        if (rr > .97) col = vec3(.03 + .012 * sin(vO.x * 90.));
        if (rr < .66) { col = mix(vec3(.05), vec3(.012), step(.2, rr)); carbon = 0.; if (rr > .63) col = vec3(.16); }
        if (outer > .5 && side > .35) { float seg = step(.28, abs(sin(ang))); float ring = step(.775, rr) * step(rr, .845); col = mix(col, ${rgb}, ring * seg);
          float mk = step(.80, rr) * step(rr, .82) * (1. - seg); col = mix(col, vec3(.75), mk * step(.5, fract(ang * 9.))); }`, { roughness: 0.62, metalness: 0.05 })
      const k = new THREE.Mesh(g, rub); k.castShadow = k.receiveShadow = true; wheel.add(k)
      const glow = keep(new THREE.MeshBasicMaterial({ color: '#ff4a12', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }))
      const disc = new THREE.Mesh(keep(new THREE.RingGeometry(r * 0.2, r * 0.45, 32).rotateY(Math.PI / 2)), glow); glow.side = THREE.DoubleSide; disc.position.x = out * size.x * 0.47; wheel.add(disc); hot.push(glow)
      spin.push(wheel); radius.push(r); if (ctr.z > 0) steer.push(hub)
      continue
    }
    const o = new THREE.Mesh(g, /wing/.test(name) ? wings : name === 'floor' ? floor : name === 'exhaust' ? metal : name === 'front-suspension' ? arms : /suspension/.test(name) ? steel : shell)
    o.name = name; o.castShadow = o.receiveShadow = true; body.add(o)
  }

  // Driver, since the model comes with an empty seat.
  const halo = new THREE.Box3().setFromObject(body.getObjectByName('halo')!), hz = halo.min.z + (halo.max.z - halo.min.z) * 0.36, hy = halo.max.y - 0.17
  const lid = keep(new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.25, clearcoat: 1 })), visor = keep(new THREE.MeshPhysicalMaterial({ color: '#08090a', roughness: 0.06, metalness: 0.7, clearcoat: 1 }))
  const helmet = new THREE.Mesh(keep(new THREE.SphereGeometry(0.128, 28, 20)), lid); helmet.position.set(0, hy, hz); helmet.scale.set(0.94, 1.02, 1.14); helmet.castShadow = true
  const glass = new THREE.Mesh(keep(new THREE.SphereGeometry(0.131, 28, 10, 0.35, Math.PI - 0.7, 1.22, 0.52)), visor); glass.position.copy(helmet.position); glass.scale.copy(helmet.scale)
  const suit = new THREE.Mesh(keep(new THREE.CapsuleGeometry(0.13, 0.2, 6, 14).rotateZ(Math.PI / 2)), keep(new THREE.MeshStandardMaterial({ color: b, roughness: 0.9 }))); suit.position.set(0, hy - 0.22, hz - 0.03)
  body.add(helmet, glass, suit)
  const lamp = keep(new THREE.MeshBasicMaterial({ color: '#4a0a05' })), box = new THREE.Box3().setFromObject(body.getObjectByName('rear-wing')!)
  const rain = new THREE.Mesh(keep(new THREE.BoxGeometry(0.07, 0.13, 0.02)), lamp); rain.position.set(0, 0.36, box.min.z - 0.01); body.add(rain)

  // Soft dark patch where the car blocks the sky.
  const sc = document.createElement('canvas'); sc.width = 64; sc.height = 128; const sg = sc.getContext('2d')!; sg.filter = 'blur(9px)'; sg.fillStyle = '#000'; sg.fillRect(14, 14, 36, 100)
  const blob = new THREE.Mesh(keep(new THREE.PlaneGeometry(2.7, 6.6).rotateX(-Math.PI / 2)), keep(new THREE.MeshBasicMaterial({ map: keep(new THREE.CanvasTexture(sc)), transparent: true, opacity: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 }))); blob.position.y = 0.025; blob.renderOrder = 3; car.add(blob)

  return {
    car, body,
    /** v in m/s, wheel angle in radians, forces in g. */
    set(v: number, dt: number, wheel: number, brake: boolean, along: number, across: number, open: boolean) {
      uni.open.value += ((open ? 1 : 0) - uni.open.value) * Math.min(1, dt * 7)
      spin.forEach((w, i) => { w.rotation.x += (v / radius[i]) * dt })
      for (const h of steer) h.rotation.y = wheel
      for (const h of hot) h.opacity += ((brake ? 0.85 : 0) - h.opacity) * Math.min(1, dt * (brake ? 5 : 1.4))
      lamp.color.set(brake || Math.floor(performance.now() / 120) % 4 ? '#4a0a05' : '#ff2a14')
      body.rotation.x += (Math.max(-0.011, Math.min(0.011, -along * 0.0028)) - body.rotation.x) * Math.min(1, dt * 8)
      body.rotation.z += (Math.max(-0.016, Math.min(0.016, across * 0.004)) - body.rotation.z) * Math.min(1, dt * 8)
    },
    dispose() { trash.forEach((q) => q.dispose()) },
  }
}
export type F1Car = Awaited<ReturnType<typeof buildCar>>
