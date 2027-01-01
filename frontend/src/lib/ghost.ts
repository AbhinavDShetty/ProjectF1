import * as THREE from 'three'
import type { RealLap } from './lap'
import { ownSkin } from './anyCar'
import { plate } from './tag'
import { Livery, painted, sticker, WORN } from './livery'
import type { LapWorld, Rival } from './lapWorld'

/** One colour per car. Team-mates share a team colour, so the second gets a paler shade and a third goes white. */
export function paints(laps: { color: string }[]) {
  const seen: Record<string, number> = {}
  return laps.map(({ color }) => { const n = (seen[color] = (seen[color] ?? 0) + 1); return n === 1 ? color : '#' + new THREE.Color(color).lerp(new THREE.Color('#ffffff'), n === 2 ? 0.55 : 0.9).getHexString() })
}

/** Parts nobody sees on a passing ghost. */
const INSIDE = /^steer|steeringwheel|^Seatbelt|^INT_|^indicator|^lcd$|^new_light$|^driver_number$|^cockpit|^tag$|carbon[45]$/

/**
 * The solid parts of the car as one shape, so a ghost costs two draws instead of hundreds. Every corner carries the colour of
 * its part, and a mark: 2 and 1 take the livery with and without the flanks, 3 is a tyre wall, 4 and 5 are the helmet.
 */
function shell(car: THREE.Object3D) {
  car.updateMatrixWorld(true)
  const home = car.matrixWorld.clone().invert(), m = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3(), pos: number[] = [], nor: number[] = [], col: number[] = [], mark: number[] = [], ix: number[] = []
  const black = new THREE.Color('#0b0c0d'), rubber = new THREE.Color('#111112'); let full = false
  car.traverse((o) => {
    const q = o as THREE.Mesh, mat = q.material as THREE.Material
    if (!q.isMesh || sticker(mat.name) || INSIDE.test(mat.name) || mat.transparent || (mat as THREE.MeshBasicMaterial).isMeshBasicMaterial) return
    const p = q.geometry.getAttribute('position'), n = q.geometry.getAttribute('normal'), base = pos.length / 3, idx = q.geometry.index
    m.multiplyMatrices(home, q.matrixWorld); nm.getNormalMatrix(m)
    const p0 = painted(mat.name), k = p0 ? 3 - p0 : mat.name === 'TIRE_SIDES' ? 3 : mat.userData.head ?? 0, paint = (mat as THREE.MeshStandardMaterial).color, c0 = mat.name ? (/^TIRE/.test(mat.name) ? rubber : black) : paint; if (p0) full = true
    for (let i = 0; i < p.count; i++) { col.push(c0.r, c0.g, c0.b); mark.push(k); v.fromBufferAttribute(p, i).applyMatrix4(m); pos.push(v.x, v.y, v.z); v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); nor.push(v.x, v.y, v.z) }
    for (let i = 0, c = idx ? idx.count : p.count; i < c; i++) ix.push(base + (idx ? idx.getX(i) : i))
  })
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('tint', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('mark', new THREE.Float32BufferAttribute(mark, 1)); g.setIndex(ix)
  return { g, full }
}

const BAND: Record<string, string> = { SOFT: '#ff2a1f', MEDIUM: '#ffd012', HARD: '#f4f2ec', INTERMEDIATE: '#35c25f', WET: '#2f86ff' }

/** A see-through car in a driver's own paint, helmet and tyres. */
function ghostSkin(l: Livery, tyre: string | null, hubs: THREE.Vector2[]) {
  const m = new THREE.MeshPhysicalMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 10, roughness: 0.42, metalness: 0.05, clearcoat: 0.9, clearcoatRoughness: 0.08 })
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { sheet: { value: l.map }, lid: { value: new THREE.Color(l.lid) }, trim: { value: new THREE.Color(l.trim) }, band: { value: new THREE.Color(BAND[tyre ?? ''] ?? BAND.SOFT) }, hubs: { value: hubs } })
    s.vertexShader = 'attribute vec3 tint; attribute float mark; varying vec3 cP, cN, cT; varying float cM;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ncP = position; cN = normal; cT = tint; cM = mark;')
    s.fragmentShader = 'uniform sampler2D sheet; uniform vec3 lid, trim, band; uniform vec2 hubs[2]; varying vec3 cP, cN, cT; varying float cM;\n' + WORN + s.fragmentShader.replace('#include <map_fragment>', `
      float k = floor(cM + .5); vec3 coat = worn(sheet, cP, normalize(cN), step(1.5, k)); // read here, outside the branches
      vec2 hub = cP.z > 0. ? hubs[0] : hubs[1]; float r = distance(cP.yz, hub) / hub.x;
      diffuseColor.rgb = k > 4.5 ? trim : k > 3.5 ? lid : k > 2.5 ? mix(cT, band, step(.74, r) * step(r, .83)) : k > .5 ? coat : cT;`)
  }
  m.customProgramCacheKey = () => 'ghost'
  return m
}

/** Puts chosen laps into a finished lap world: one solid car, the rest as see-through ghosts. `usual` is the paint the car has without them. */
export function makeRaces(base: LapWorld, usual: Livery | null) {
  let shape: ReturnType<typeof shell> | null = null, undo = () => {}, drawn: THREE.Mesh | null = null
  const { group, model, lineAt, slopeAt, path: { n, step: ds } } = base
  const clear = () => { undo(); undo = () => {}; drawn = null; base.use(base.run) }

  const race = (laps: RealLap[], main: number, coats: (Livery | null)[] = []): LapWorld => {
    const seen = (drawn ?? base.line).visible // the racing line stays on or off when the solid car changes
    clear()
    const colors = paints(laps), made: THREE.Object3D[] = [], trash: { dispose(): void }[] = []
    const keep = <T extends { dispose(): void }>(x: T) => (trash.push(x), x), add = (o: THREE.Object3D, to: THREE.Object3D) => { to.add(o); made.push(o) }
    shape ??= shell(model.car)
    const { g: body, full } = shape, w = (q: string) => { const a: number[] = []; model.car.updateMatrixWorld(true); model.car.traverse((o) => { if (o.name === q) { const v = model.car.worldToLocal(o.getWorldPosition(new THREE.Vector3())); a.push(v.y, v.z) } }); return new THREE.Vector2(a[0] ?? 0.36, a[1] ?? 1.6) }, hubs = [w('hub-LF'), w('hub-LR')]
    const first = base.real, same = first && ownSkin(first) ? ownSkin(laps[main]) && laps[main].code === first.code : false
    model.wear?.(same ? null : coats[main] ?? null)
    const label = (i: number, to: THREE.Object3D) => { const s = plate(laps[i].code, colors[i], i === main); s.scale.set(3.9, 1.46, 1); keep(s.material); keep(s.material.map!); s.position.y = 3.2 + (i === main ? 0 : 2.3 * (1 + i - +(i > main))); add(s, to) }
    label(main, model.car)
    const ghosts = laps.flatMap((lap, i) => {
      if (i === main) return []
      const car = new THREE.Group(), hide = { transparent: true, polygonOffset: true }
      // First only its depth, then its colour: that way the far side of the car never shows through the near side.
      const depth = new THREE.Mesh(body, keep(new THREE.MeshBasicMaterial({ ...hide, colorWrite: false, polygonOffsetFactor: 3, polygonOffsetUnits: 14 }))); depth.renderOrder = 8 + i * 2; depth.castShadow = true
      const coat = full ? coats[i] : null
      const skin = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>(body, keep(coat ? ghostSkin(coat, lap.tyre, hubs) : new THREE.MeshStandardMaterial({ ...hide, color: colors[i], emissive: colors[i], emissiveIntensity: 0.3, roughness: 0.5, opacity: 0.45, depthWrite: false, polygonOffsetFactor: 2, polygonOffsetUnits: 10 }))); skin.renderOrder = 9 + i * 2
      // Nearly solid when alone, and thin where it would hide the car being followed.
      if (coat) skin.onBeforeRender = () => { const d = Math.max(0, Math.min(1, (car.position.distanceTo(model.car.position) - 2) / 6)); skin.material.opacity = 0.45 + 0.47 * d * d * (3 - 2 * d) }
      car.add(depth, skin); label(i, car); add(car, group)
      return [{ run: lap, car }]
    })

    // The racing line again, coloured by what the solid car's driver does.
    const run = laps[main], doing = new Float32Array(n * 3), wrap = (i: number) => ((i % n) + n) % n, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), pos: number[] = [], col: number[] = [], ix: number[] = []
    for (let i = 0, q = Math.floor(run.start / ds); i < run.s.length; i++) for (const to = Math.floor((run.start + run.s[i]) / ds); q <= to; q++) doing.set(run.brk[i] ? [1, 0.12, 0.06] : run.thr[i] > 95 ? [0.92, 0.95, 0.93] : [1, 0.68, 0.1], wrap(q) * 3)
    for (let i = 0; i <= n; i++) {
      lineAt(i, 0.03, a); lineAt(i + 0.5, 0, b); lineAt(i - 0.5, 0, c)
      const dx = b.x - c.x, dz = b.z - c.z, l = Math.hypot(dx, dz) || 1, j = wrap(i) * 3
      for (const o of [-0.06, 0.06]) { pos.push(a.x - (dz / l) * o, a.y + slopeAt(i) * o, a.z + (dx / l) * o); col.push(doing[j], doing[j + 1], doing[j + 2]) }
      if (i) { const q = i * 2; ix.push(q - 2, q - 1, q, q, q - 1, q + 1) }
    }
    const lg = keep(new THREE.BufferGeometry()); lg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); lg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); lg.setIndex(ix)
    const line = new THREE.Mesh(lg, keep(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -10 }))); line.renderOrder = 3
    add(line, group); line.visible = seen; drawn = line; base.line.visible = false

    base.use(run, ghosts)
    undo = () => { base.line.visible = true; model.wear?.(usual); made.forEach((o) => o.removeFromParent()); trash.forEach((x) => x.dispose()) }
    const rivals: Rival[] = laps.map((lap, i) => ({ lap, color: colors[i], solid: i === main }))
    return { ...base, run, real: run, line: line as unknown as LapWorld['line'], rivals, span: Math.max(...laps.map((l) => l.time)) + 1.2 }
  }
  return { race, clear, dispose() { clear(); shape?.g.dispose() } }
}
