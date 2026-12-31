import * as THREE from 'three'
import type { F1Car } from './car'
import { at, Run, step } from './lap'

/** Smooth value of a closed series at a fractional index. */
export const cubic = (a: ArrayLike<number>, u: number) => {
  const n = a.length, w = (i: number) => ((i % n) + n) % n, i = Math.floor(u), f = u - i, q = [a[w(i - 1)], a[w(i)], a[w(i + 1)], a[w(i + 2)]]
  return q[1] + 0.5 * f * (q[2] - q[0] + f * (2 * q[0] - 5 * q[1] + 4 * q[2] - q[3] + f * (3 * (q[1] - q[2]) + q[3] - q[0])))
}

const turnBy = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

/**
 * Drives a car along a lap and films it from a helicopter. Shared by the drawn tracks and the local full models.
 * Like the real broadcast shot: far away on a long lens, trailing to one side, following the run of the
 * circuit instead of every twitch of the car, with a little air left in front of the nose.
 */
export function makeDriver(o: {
  run: Run; model: Pick<F1Car, 'car' | 'set'>; sun: THREE.DirectionalLight; SUN: THREE.Vector3
  /** Position in path points at time t, and metres per point. */
  uOf: (t: number) => number; ds: number
  lineAt: (u: number, h: number, out: THREE.Vector3) => THREE.Vector3; bend: (u: number) => number; slope: (u: number) => number
  /** Buildings stand close to the road, so look down more steeply. */ city?: boolean
}) {
  const { run, model, sun, SUN, uOf, ds, lineAt } = o, half = 1.8 / ds
  const AWAY = 132, TILT = o.city ? 0.98 : 0.75
  const here = new THREE.Vector3(), ahead = new THREE.Vector3(), back = new THREE.Vector3(), look = new THREE.Vector3(), fwd = new THREE.Vector3(), lead = new THREE.Vector3(), want = new THREE.Vector3(), was = new THREE.Vector3()
  // Shadows move in whole texels, or their edges crawl as the car drives.
  const side = new THREE.Vector3(0, 1, 0).cross(SUN).normalize(), rise = SUN.clone().cross(side), texel = (sun.shadow.camera.right - sun.shadow.camera.left) / sun.shadow.mapSize.x
  const snap = (v: THREE.Vector3) => { const a = v.dot(side), b = v.dot(rise); return v.addScaledVector(side, Math.round(a / texel) * texel - a).addScaledVector(rise, Math.round(b / texel) * texel - b) }
  let bearing = 0, tall = 34, air = 0, fresh = true

  /** General direction of the circuit here, over about 400 m. */
  const heading = (u: number) => { lineAt(u + 230 / ds, 0, ahead); lineAt(u - 170 / ds, 0, back); return Math.atan2(ahead.x - back.x, ahead.z - back.z) }

  /** Move the car to time t and aim the camera. Returns what the display needs. */
  const update = (t: number, dt: number, spin: number, cam: THREE.PerspectiveCamera, wide: boolean) => {
    const u = uOf(t), v = at(run.v, t) / 3.6
    was.copy(here); lineAt(u, 0.012, here)
    if (was.distanceTo(here) > 40) fresh = true // the viewer jumped to another part of the lap
    const run0 = heading(u)
    lineAt(u + half, 0.012, ahead); lineAt(u - half, 0.012, back)
    model.car.position.copy(here); model.car.up.set(0, 1, 0)
    fwd.subVectors(ahead, back).normalize()
    model.car.rotation.set(-Math.asin(fwd.y), Math.atan2(fwd.x, fwd.z), Math.atan(o.slope(u)), 'YXZ')
    const kk = o.bend(u), long = (at(run.v, t + 0.15) - at(run.v, t - 0.15)) / 3.6 / 0.3 / 9.81, lat = (v * v * kk) / 9.81
    const straight = step(run.thr, t) > 97 && Math.abs(kk) < 0.0014 && v > 55
    model.set(v, dt, Math.max(-0.35, Math.min(0.35, -Math.atan(3.4 * kk) * 1.15)), !!step(run.brk, t), long, lat, straight)

    air += dt
    want.copy(fwd).multiplyScalar(3 + v * 0.06); const high = (wide ? 30 : 42) + v * 0.11
    if (fresh) { bearing = run0; lead.copy(want); tall = high; fresh = false } else {
      // A helicopter swings round slowly however tight the corner is.
      const d = turnBy(run0 - bearing); bearing += Math.max(-0.5 * dt, Math.min(0.5 * dt, d * (1 - Math.exp(-dt * 0.9))))
      lead.lerp(want, 1 - Math.exp(-dt * 1.3)); tall += (high - tall) * (1 - Math.exp(-dt * 0.8))
    }
    const a = bearing + 0.62 + Math.sin(air * 0.11) * 0.12 + spin, tilt = TILT + Math.sin(air * 0.083 + 1) * 0.025
    look.copy(here).add(lead); look.x += Math.sin(air * 0.9) * 0.14; look.y += Math.sin(air * 1.23) * 0.1
    cam.position.set(look.x - Math.sin(a) * Math.cos(tilt) * AWAY, look.y + Math.sin(tilt) * AWAY, look.z - Math.cos(a) * Math.cos(tilt) * AWAY)
    cam.up.set(0, 1, 0); cam.lookAt(look)
    cam.fov = (2 * Math.atan(tall / 2 / AWAY) * 180) / Math.PI; cam.updateProjectionMatrix()
    snap(sun.target.position.copy(look)); sun.position.copy(sun.target.position).addScaledVector(SUN, 200)
    return { v: v * 3.6, gear: step(run.gear, t), thr: at(run.thr, t), brk: !!step(run.brk, t), rpm: at(run.rpm, t), long, lat, straight }
  }
  return { here, update }
}
