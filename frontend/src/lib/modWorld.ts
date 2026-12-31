import * as THREE from 'three'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'
import { buildCar } from './car'
import { cubic, makeDriver } from './driver'
import { CAR, LapFile, Path, RealLap, Run, simulate } from './lap'
import type { LapWorld } from './lapWorld'
import { album, bytes, localModels, Mat, material, Pics, shape } from './mod'
import { buildModCar } from './modCar'

type File = {
  step: number; x: number[]; y: number[]; z: number[]; slope: number[]; start: number; s: number[] | null
  cams: number[][]; mats: Mat[]; pics: Pics
  /** material, vertices, indices, place in the file, nearest and farthest distance to draw at, casts a shadow */
  blocks: [number, number, number, number, number, number, number][]
}

/** The complete circuit model from this computer, drawn block by block as the camera needs it. */
export async function makeModWorld(id: string, file: LapFile): Promise<LapWorld> {
  const group = new THREE.Scene(), bin: { dispose(): void }[] = [], keep = <T extends { dispose(): void }>(x: T) => (bin.push(x), x)
  const t0 = performance.now(), at = `/local/tracks/${id}/`, real0 = file.lap
  const [t, shapes, pictures, sky, light, model] = await Promise.all([
    fetch(at + 'track.json').then((r) => { if (!r.ok) throw new Error('no track'); return r.json() as Promise<File> }), bytes(at + 'shapes.bin'), bytes(at + 'pictures.bin'),
    new THREE.TextureLoader().loadAsync('/world/sky.webp'), new HDRLoader().loadAsync('/world/sky.hdr'),
    localModels().includes('car') ? buildModCar(id, real0?.name ?? '', real0?.tyre ?? 'SOFT') : buildCar(real0?.team ?? '', real0?.color ?? '#ff3120', real0?.tyre ?? 'SOFT', real0?.number ?? 26),
  ])
  performance.measure('files', { start: t0 }); const t1 = performance.now()
  bin.push(sky, light, model)
  sky.colorSpace = THREE.SRGBColorSpace; sky.mapping = light.mapping = THREE.EquirectangularReflectionMapping
  group.background = sky; group.environment = light; group.environmentIntensity = 1.05
  group.fog = new THREE.Fog('#b9c5d0', 500, 5200)
  const SUN = new THREE.Vector3(0.55, 0.743, 0.38).normalize(), sun = new THREE.DirectionalLight('#fff1dc', 3.3)
  sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.05
  Object.assign(sun.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 10, far: 420 })
  group.add(sun, sun.target)

  // ---- the lap, along the model's own racing line
  const n = t.x.length, ds = t.step, wrap = (i: number) => ((i % n) + n) % n, zero = () => new Float64Array(n)
  const p: Path = { n, step: ds, x: Float64Array.from(t.x), y: Float64Array.from(t.y), z: Float64Array.from(t.z), nx: zero(), nz: zero(), off: zero(), k: zero(), lk: zero() }
  for (let i = 0; i < n; i++) { const a = wrap(i - 1), b = wrap(i + 1), dx = p.x[b] - p.x[a], dz = p.z[b] - p.z[a], l = Math.hypot(dx, dz) || 1; p.nx[i] = -dz / l; p.nz[i] = dx / l }
  for (let i = 0; i < n; i++) {
    const a = wrap(i - 5), b = wrap(i + 5), ax = p.x[a], az = p.z[a], bx = p.x[i], bz = p.z[i], cx = p.x[b], cz = p.z[b]
    p.k[i] = p.lk[i] = (2 * ((bx - ax) * (cz - az) - (bz - az) * (cx - ax))) / (Math.hypot(bx - ax, bz - az) * Math.hypot(cx - bx, cz - bz) * Math.hypot(cx - ax, cz - az) || 1)
  }
  const real: RealLap | null = real0 && t.s ? { ...real0, s: t.s, start: t.start } : null
  const run: Run = real ?? { ...simulate(p, CAR), start: 0 }
  const sAt = (q: number) => { const x = Math.max(0, Math.min(run.s.length - 1.001, q * 10)), i = Math.floor(x); return run.s[i] + (run.s[i + 1] - run.s[i]) * (x - i) }
  const uOf = (q: number) => (run.start + sAt(q)) / ds
  const lineAt = (u: number, h: number, out: THREE.Vector3) => out.set(cubic(p.x, u), cubic(p.y, u) + h, cubic(p.z, u))

  // ---- the circuit: one batch per material, each made of blocks that are skipped when out of sight
  const pic = album(pictures, t.pics, keep), sets = new Map<string, File['blocks']>()
  for (const b of t.blocks) { const k = b[0] + (b[6] ? 's' : ''); (sets.get(k) ?? sets.set(k, []).get(k)!).push(b) }
  const looks = t.mats.map((m) => material(m, pic, keep)), batches: { mesh: THREE.BatchedMesh; list: { i: number; c: THREE.Vector3; r: number; near: number; far: number; on: boolean }[] }[] = []
  const ball = new THREE.Sphere(), box = new THREE.Box3()
  for (const list of sets.values()) {
    const m = list[0][0], batch = new THREE.BatchedMesh(list.length, list.reduce((a, b) => a + b[1], 0), list.reduce((a, b) => a + b[2], 0), looks[m])
    const seen: (typeof batches)[number]['list'] = []; batches.push({ mesh: batch, list: seen })
    for (const [, nv, ni, o, near, lim] of list) {
      const g = shape(shapes, nv, ni, o), k = batch.addGeometry(g), i = batch.addInstance(k), s = g.boundingSphere!
      // Work out the bounds now: the shapes are released once they are on the graphics card.
      batch.getBoundingSphereAt(k, ball); batch.getBoundingBoxAt(k, box)
      seen.push({ i, c: s.center.clone(), r: s.radius, near, far: lim || Infinity, on: true })
    }
    batch.sortObjects = false; batch.castShadow = !!list[0][6]; batch.receiveShadow = true; batch.frustumCulled = false
    // Paint and dirt lie on the road, so draw them after it and before glass and fences.
    if (looks[m].transparent) batch.renderOrder = 1 + m / 1000
    const free = function (this: THREE.BufferAttribute) { this.array = new (this.array.constructor as Uint32ArrayConstructor)(0) }
    batch.geometry.index!.onUpload(free); for (const a of Object.values(batch.geometry.attributes)) (a as THREE.BufferAttribute).onUpload(free)
    keep(batch); group.add(batch)
  }
  performance.measure('shapes', { start: t1 })
  const v = new THREE.Vector3()
  const frustum = new THREE.Frustum(), pv = new THREE.Matrix4(), one = new THREE.Sphere()
  /** Skip blocks too small to see from here, and whole materials with nothing in view or near enough to cast a shadow. */
  const thin = (cam: THREE.PerspectiveCamera, car: THREE.Vector3) => {
    const zoom = Math.tan((cam.fov * Math.PI) / 360) / 0.45
    cam.updateMatrixWorld(); frustum.setFromProjectionMatrix(pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
    for (const { mesh, list } of batches) {
      let any = false
      for (const q of list) {
        const d = Math.max(0, v.subVectors(q.c, cam.position).length() - q.r) * zoom, on = d < q.far * (q.on ? 1.06 : 1) && d >= q.near * 0.98
        if (on !== q.on) { q.on = on; mesh.setVisibleAt(q.i, on) }
        if (on && !any) { one.center.copy(q.c); one.radius = q.r + 2; any = frustum.intersectsSphere(one) || (mesh.castShadow && car.distanceTo(q.c) < q.r + 200) }
      }
      mesh.visible = any
    }
  }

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
    for (const o of [-0.06, 0.06]) { pos.push(p.x[j] + p.nx[j] * o, p.y[j] + s * o + 0.025, p.z[j] + p.nz[j] * o); col.push(doing[j * 3], doing[j * 3 + 1], doing[j * 3 + 2]) }
    if (i) { const q = i * 2; ix.push(q - 2, q - 1, q, q, q - 1, q + 1) }
  }
  const lg = keep(new THREE.BufferGeometry()); lg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); lg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); lg.setIndex(ix)
  const line = new THREE.Mesh(lg, keep(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 }))); line.renderOrder = 3; group.add(line)

  // ---- car and cameras; trackside shots use the circuit's own television positions
  group.add(model.car)
  const cams = t.cams, slope = Float64Array.from(t.slope)
  const drive = makeDriver({
    run, model, sun, SUN, uOf, ds, lineAt, bend: (u) => cubic(p.lk, u), slope: (u) => cubic(slope, u), onboard: { back: 0.55, up: 1.22, look: 0.5 }, heli: [24, 52],
    post: (u, out) => {
      const f = wrap(Math.floor(u)) / n
      let k = cams.findIndex((c) => (c[3] <= c[4] ? f >= c[3] && f < c[4] : f >= c[3] || f < c[4]))
      if (k >= 0) { out.set(cams[k][0], cams[k][1], cams[k][2]); return k }
      k = Math.floor((u * ds) / 200); const q = ((k + 0.6) * 200) / ds; lineAt(q, 7, out); out.x += cubic(p.nx, q) * 14; out.z += cubic(p.nz, q) * 14; return 1000 + k
    },
  })
  const update: typeof drive.update = (q, dt, view, spin, cam, wide) => { const r = drive.update(q, dt, view, spin, cam, wide); thin(cam, drive.here); return r }
  return { group, run, real, measured: true, exact: true, path: p, line, kerbs: 0, here: drive.here, update, dispose() { bin.forEach((x) => x.dispose()) } }
}
