import * as THREE from 'three'
import type { F1Car } from './car'
import { Livery, painted, sticker, WORN } from './livery'
import { album, Mat, material, shape, shapes } from './mod'

type File = {
  mats: Mat[]; parts: [number, number, number, number, string, string, number, number[]][]; tyres: Record<string, string>
  pivots: Record<string, [number, number, number]>; swing: Record<string, [number[], number[]]>; skins: Record<string, Record<string, string>>
}
export type Who = 'russell' | 'antonelli'
/** Every livery of the season: its name in the files, the circuit it was made for and a label. */
export const LIVERIES: [string, string, string][] = [
  ['01', '', 'Season start'], ['03japan', 'suzuka', 'Japan'], ['04miami', 'miami', 'Miami'], ['05canada', 'montreal', 'Canada'], ['06monaco', 'monaco', 'Monaco'], ['07', '', 'Round 7'],
  ['09gbr', 'silverstone', 'Great Britain'], ['10belgium', 'spa-francorchamps', 'Belgium'], ['11hungary', 'hungaroring', 'Hungary'], ['13monza', 'monza', 'Monza'], ['16sepang', 'sepang', 'Sepang'], ['18usa', 'austin', 'United States'],
]
/** The livery raced at a circuit; anywhere else wears the first one of the season. */
export const liveryAt = (circuit: string) => LIVERIES.find((l) => l[1] === circuit)?.[0] ?? '01'

/** The full car model, with turning wheels, steering, opening wings and brake glow. */
export async function buildModCar(who: Who, livery: string, tyre: string | null, large = false): Promise<F1Car> {
  const trash: { dispose(): void }[] = [], keep = <T extends { dispose(): void }>(x: T) => (trash.push(x), x)
  const f: File = await fetch('/car/car.json').then((r) => { if (!r.ok) throw new Error('no car'); return r.json() })
  const skin = f.skins[`${who === 'russell' ? 'Russell' : 'Antonelli'}_${livery}`] ?? {}, rubber = f.tyres[tyre ?? 'SOFT'] ?? f.tyres.SOFT
  // Swap in this livery's paint and this set of tyres, so only the pictures in use are loaded.
  const worn = f.mats.map((m) => { const own = m.tyre ? rubber : m.paint && skin[m.paint]; return /^mirror$/i.test(m.name) ? { ...m, tex: {} } : own ? { ...m, tex: { ...m.tex, Diffuse: own } } : m })
  const [data, pic] = await Promise.all([shapes(), album(worn.flatMap((m) => Object.values(m.tex)), large, keep)])
  const mats = worn.map((m) => {
    const o = material(m, pic, keep)
    if (/paint|wing|carbon|TCAM/i.test(m.name)) { o.clearcoat = /paint|wing/.test(m.name) ? 1 : 0.6; o.clearcoatRoughness = 0.05; o.metalness = /paint/.test(m.name) ? 0.25 : 0.1; o.roughness = 0.34 }
    if (/^mirror$/i.test(m.name)) { o.metalness = 1; o.roughness = 0.02; o.color.set('#ffffff') }
    if (m.tyre) { o.roughness = 0.82; o.specularIntensity = 0.5 }
    return o
  })
  const lights = f.mats.map((m, i) => (/new_light|rear_light/.test(m.name) ? mats[i] : null)).filter((m) => !!m)
  for (const m of lights) { m.emissive.set('#ff1206'); m.emissiveMap = null; m.emissiveIntensity = 0 }

  const car = new THREE.Group(), body = new THREE.Group(), spots: Record<string, THREE.Group> = { BODY: body }
  car.add(body)
  // Hubs steer and carry the brakes; wheels turn inside them.
  for (const c of ['LF', 'RF', 'LR', 'RR']) {
    const hub = new THREE.Group(), wheel = new THREE.Group(), w = f.pivots['WHEEL_' + c]
    hub.name = 'hub-' + c; hub.position.set(...w); hub.add(wheel); car.add(hub); spots['WHEEL_' + c] = wheel; spots['HUB_' + c] = hub
    for (const k of ['SUSP_', 'DISC_']) { const g = new THREE.Group(), q = f.pivots[k + c]; g.position.set(q[0] - w[0], q[1] - w[1], q[2] - w[2]); (k === 'DISC_' ? wheel : hub).add(g); spots[k + c] = g }
  }
  for (const k of ['STEER_HR', 'R_ATV1', 'F_ATV1', 'F_ATV2', 'R_ATV2']) { const g = new THREE.Group(); g.position.set(...f.pivots[k]); if (k === 'R_ATV2') { g.position.sub(spots.R_ATV1.position); spots.R_ATV1.add(g) } else body.add(g); spots[k] = g }
  for (const [mat, nv, ni, o, grp, tag, shadow, uv] of f.parts) {
    if ((tag === 'russell' || tag === 'antonelli') && tag !== who) continue
    const mesh = new THREE.Mesh(keep(shape(data, nv, ni, o, uv)), mats[mat])
    mesh.castShadow = !!shadow && !mats[mat].transparent; mesh.receiveShadow = true
    ;(spots[grp] ?? body).add(mesh)
  }
  const flaps = Object.entries(f.swing).filter(([k]) => spots[k]).map(([k, [a, b]]) => ({ g: spots[k], a: new THREE.Quaternion(...(a as [number, number, number, number])).normalize(), b: new THREE.Quaternion(...(b as [number, number, number, number])).normalize() }))

  // The mod relies on the game for its driver, so ours sits in: helmet, visor and suit.
  const lid = keep(new THREE.MeshPhysicalMaterial({ color: who === 'russell' ? '#12389c' : '#e9ecef', roughness: 0.22, clearcoat: 1 })), dark = keep(new THREE.MeshPhysicalMaterial({ color: '#07080a', roughness: 0.05, metalness: 0.75, clearcoat: 1 })), cloth = keep(new THREE.MeshStandardMaterial({ color: '#0c0e10', roughness: 0.92 })), trim = keep(new THREE.MeshPhysicalMaterial({ color: '#00c9ae', roughness: 0.25, clearcoat: 1 }))
  lid.userData.head = 4; trim.userData.head = 5
  const head = new THREE.Group(); head.position.set(0, 0.815, 0.1)
  const lay = (g: THREE.BufferGeometry, m: THREE.Material, y = 0, z = 0) => { const q = new THREE.Mesh(keep(g), m); q.position.set(0, y, z); q.castShadow = q.receiveShadow = true; head.add(q); return q }
  lay(new THREE.SphereGeometry(0.126, 40, 28), lid).scale.set(0.93, 1.03, 1.13)
  lay(new THREE.SphereGeometry(0.1285, 40, 12, 0.32, Math.PI - 0.64, 1.2, 0.5), dark).scale.set(0.93, 1.03, 1.13)
  lay(new THREE.SphereGeometry(0.1275, 40, 4, 0, Math.PI * 2, 0.86, 0.1), trim).scale.set(0.93, 1.03, 1.13)
  lay(new THREE.SphereGeometry(0.1275, 40, 3, 0, Math.PI * 2, 1.86, 0.06), trim).scale.set(0.93, 1.03, 1.13)
  lay(new THREE.CylinderGeometry(0.075, 0.12, 0.12, 24), cloth, -0.13, -0.02)
  const chest = lay(new THREE.CapsuleGeometry(0.14, 0.2, 8, 20), cloth, -0.3, -0.02); chest.rotation.z = Math.PI / 2
  for (const s of [-1, 1]) { // arms down to the wheel, ending in gloves
    const a = new THREE.Vector3(s * 0.19, -0.27, 0.02), b = new THREE.Vector3(s * 0.19, -0.33, 0.2), c = new THREE.Vector3(s * 0.115, -0.2, 0.355)
    lay(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(a, b, c), 14, 0.042, 12), cloth)
    const g = lay(new THREE.SphereGeometry(0.044, 18, 14), cloth, c.y, c.z); g.position.x = c.x; g.scale.set(0.8, 1.25, 1)
  }
  body.add(head)

  const hot: THREE.MeshBasicMaterial[] = []
  for (const c of ['LF', 'RF', 'LR', 'RR']) {
    const glow = keep(new THREE.MeshBasicMaterial({ color: '#ff4a12', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }))
    const disc = new THREE.Mesh(keep(new THREE.RingGeometry(0.075, 0.15, 40).rotateY(Math.PI / 2)), glow); disc.position.x = (c[0] === 'L' ? 1 : -1) * 0.02; spots['DISC_' + c].add(disc); hot.push(glow)
  }
  // Soft dark patch where the car blocks the sky.
  const sc = document.createElement('canvas'); sc.width = 64; sc.height = 160; const sg = sc.getContext('2d')!; sg.filter = 'blur(8px)'; sg.fillStyle = '#000'; sg.fillRect(13, 13, 38, 134)
  const blob = new THREE.Mesh(keep(new THREE.PlaneGeometry(2.5, 6.2).rotateX(-Math.PI / 2)), keep(new THREE.MeshBasicMaterial({ map: keep(new THREE.CanvasTexture(sc)), transparent: true, opacity: 0.82, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -8 }))); blob.position.y = 0.012; car.add(blob)

  // Another driver's paint over the same shape. Each mesh knows where it sits on a standing car, so moving flaps keep their paint.
  const coats: { mesh: THREE.Mesh; own: THREE.Material; coat?: THREE.MeshPhysicalMaterial; rest: THREE.Matrix4 }[] = [], stickers: THREE.Object3D[] = [], sheet = { value: null as THREE.Texture | null }, own = [lid.color.getStyle(), trim.color.getStyle()]
  car.updateMatrixWorld(true)
  car.traverse((o) => { const mesh = o as THREE.Mesh, m = mesh.material as THREE.Material | undefined; if (!m?.name) return; if (sticker(m.name)) stickers.push(o); else if (painted(m.name)) coats.push({ mesh, own: m, rest: mesh.matrixWorld.clone() }) })
  const wear = (l: Livery | null) => {
    sheet.value = l?.map ?? null; lid.color.set(l?.lid ?? own[0]); trim.color.set(l?.trim ?? own[1])
    for (const o of stickers) o.visible = !l
    for (const q of coats) {
      if (l && !q.coat) {
        const body = painted(q.own.name) === 1 ? 1 : 0, m = (q.coat = keep(new THREE.MeshPhysicalMaterial({ name: q.own.name, normalMap: (q.own as THREE.MeshPhysicalMaterial).normalMap, roughness: 0.38, metalness: 0.08, clearcoat: 1, clearcoatRoughness: 0.06 })))
        m.onBeforeCompile = (s) => {
          s.uniforms.sheet = sheet; s.uniforms.rest = { value: q.rest }; s.uniforms.flank = { value: body }
          s.vertexShader = 'uniform mat4 rest; varying vec3 cP, cN;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ncP = (rest * vec4(position, 1.)).xyz; cN = mat3(rest) * normal;')
          s.fragmentShader = 'uniform sampler2D sheet; uniform float flank; varying vec3 cP, cN;\n' + WORN + s.fragmentShader.replace('#include <map_fragment>', 'diffuseColor.rgb = worn(sheet, cP, normalize(cN), flank);')
        }
        m.customProgramCacheKey = () => 'coat'
      }
      q.mesh.material = l ? q.coat! : q.own
    }
  }

  let open = 0
  const wheels = ['LF', 'RF', 'LR', 'RR'].map((c) => ({ g: spots['WHEEL_' + c], r: f.pivots['WHEEL_' + c][1] }))
  return {
    car, body, wear,
    set(v: number, dt: number, wheel: number, brake: boolean, along: number, across: number, opened: boolean) {
      open += ((opened ? 1 : 0) - open) * Math.min(1, dt * 7)
      for (const q of flaps) q.g.quaternion.slerpQuaternions(q.a, q.b, open)
      for (const w of wheels) w.g.rotation.x += (v / w.r) * dt
      spots.HUB_LF.rotation.y = spots.HUB_RF.rotation.y = wheel; spots.STEER_HR.rotation.z = -wheel * 5
      for (const h of hot) h.opacity += ((brake ? 0.85 : 0) - h.opacity) * Math.min(1, dt * (brake ? 5 : 1.4))
      const on = !v || brake || Math.floor(performance.now() / 120) % 4 ? 0.05 : 2.4; for (const m of lights) m.emissiveIntensity = on
      body.rotation.x += (Math.max(-0.009, Math.min(0.009, -along * 0.0022)) - body.rotation.x) * Math.min(1, dt * 8)
      body.rotation.z += (Math.max(-0.012, Math.min(0.012, across * 0.003)) - body.rotation.z) * Math.min(1, dt * 8)
    },
    dispose() { trash.forEach((q) => q.dispose()) },
  }
}
