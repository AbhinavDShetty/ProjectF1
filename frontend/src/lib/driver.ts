import * as THREE from 'three'
import type { F1Car } from './car'
import { at, Run, step } from './lap'
import type { View } from './lapWorld'

/** Smooth value of a closed series at a fractional index. */
export const cubic = (a: ArrayLike<number>, u: number) => {
  const n = a.length, w = (i: number) => ((i % n) + n) % n, i = Math.floor(u), f = u - i, q = [a[w(i - 1)], a[w(i)], a[w(i + 1)], a[w(i + 2)]]
  return q[1] + 0.5 * f * (q[2] - q[0] + f * (2 * q[0] - 5 * q[1] + 4 * q[2] - q[3] + f * (3 * (q[1] - q[2]) + q[3] - q[0])))
}

/** Drives a car along a lap and aims the camera. Shared by the drawn tracks and the local full models. */
export function makeDriver(o: {
  run: Run; model: Pick<F1Car, 'car' | 'set'>; sun: THREE.DirectionalLight; SUN: THREE.Vector3
  /** Position in path points at time t, and metres per point. */
  uOf: (t: number) => number; ds: number
  lineAt: (u: number, h: number, out: THREE.Vector3) => THREE.Vector3; bend: (u: number) => number; slope: (u: number) => number
  /** Trackside camera for a place on the lap: a number for it, with its position written to `out`. */
  post: (u: number, out: THREE.Vector3) => number
  onboard?: { back: number; up: number; look: number }; /** Helicopter distance behind and above, in metres. */ heli?: [number, number]
}) {
  const { run, model, sun, SUN, uOf, ds, lineAt } = o, seat = o.onboard ?? { back: 0.72, up: 1.24, look: 0.5 }, [hb, hu] = o.heli ?? [34, 34]
  const here = new THREE.Vector3(), ahead = new THREE.Vector3(), back = new THREE.Vector3(), eye = new THREE.Vector3(), look = new THREE.Vector3(), we = new THREE.Vector3(), wl = new THREE.Vector3(), fwd = new THREE.Vector3(), was = new THREE.Vector3()
  let fresh = true, tvAt = -1, shot: View = 'chase'
  const tvU = new THREE.Vector3(), half = 1.8 / ds

  /** Move the car to time t and aim the camera. Returns what the display needs. */
  const update = (t: number, dt: number, view: View, spin: number, cam: THREE.PerspectiveCamera, wide: boolean) => {
    const u = uOf(t), v = at(run.v, t) / 3.6
    was.copy(here); lineAt(u, 0.012, here); if (!fresh && was.distanceTo(here) < 30) { was.subVectors(here, was); eye.add(was); look.add(was) } else fresh = true // ride along, so only turns and speed changes ease; after a jump, start afresh
    lineAt(u + half, 0.012, ahead); lineAt(u - half, 0.012, back)
    model.car.position.copy(here); model.car.up.set(0, 1, 0)
    fwd.subVectors(ahead, back).normalize()
    model.car.rotation.set(-Math.asin(fwd.y), Math.atan2(fwd.x, fwd.z), Math.atan(o.slope(u)), 'YXZ')
    sun.target.position.copy(here); sun.position.copy(here).addScaledVector(SUN, 200)
    const kk = o.bend(u), long = (at(run.v, t + 0.15) - at(run.v, t - 0.15)) / 3.6 / 0.3 / 9.81, lat = (v * v * kk) / 9.81
    const straight = step(run.thr, t) > 97 && Math.abs(kk) < 0.0014 && v > 55
    model.set(v, dt, Math.max(-0.35, Math.min(0.35, -Math.atan(3.4 * kk) * 1.15)), !!step(run.brk, t), long, lat, straight)
    if (view !== shot) { shot = view; fresh = true }
    let fov = 46, ease = 1
    const yaw = Math.atan2(fwd.x, fwd.z) + spin
    if (view === 'chase') {
      const d = 6.2 + v * 0.02
      we.set(here.x - Math.sin(yaw) * d, here.y - fwd.y * d * Math.cos(spin) + 1.62, here.z - Math.cos(yaw) * d)
      wl.copy(here).addScaledVector(fwd, spin ? 0.6 : 5); wl.y += 0.75
      ease = 1 - Math.exp(-dt * 8); fov = 48 + v * 0.1
    } else if (view === 'onboard') {
      we.copy(here).addScaledVector(fwd, -seat.back); we.y += seat.up
      lineAt(u + ((6 + v / 14) * 4) / ds, seat.look, wl); wl.lerp(ahead.copy(here).addScaledVector(fwd, 40), 0.55); fov = 66 + v * 0.08
    } else if (view === 'heli') {
      we.set(here.x - Math.sin(yaw + 0.5) * hb, here.y + hu, here.z - Math.cos(yaw + 0.5) * hb); wl.copy(here).addScaledVector(fwd, 8)
      ease = 1 - Math.exp(-dt * 2.2); fov = 40
    } else {
      const post = o.post(u, we)
      if (post !== tvAt || fresh) { tvAt = post; tvU.copy(we); fresh = true }
      we.copy(tvU); wl.copy(here); wl.y += 0.5
      fov = Math.max(7, Math.min(48, (2 * Math.atan(5.5 / Math.max(6, we.distanceTo(here))) * 180) / Math.PI))
    }
    if (fresh) { eye.copy(we); look.copy(wl); fresh = false } else { eye.lerp(we, ease); look.lerp(wl, view === 'heli' ? ease : view === 'chase' ? Math.min(1, ease * 1.6) : 1) }
    if (view === 'chase') { const y = here.y + 0.6; if (eye.y < y) eye.y = y }
    if (!wide) fov = Math.min(88, fov * 1.32)
    cam.fov += (fov - cam.fov) * (view === 'tv' || dt === 0 ? 1 : Math.min(1, dt * 4)); cam.updateProjectionMatrix()
    cam.position.copy(eye); cam.up.set(0, 1, 0); cam.lookAt(look)
    return { v: v * 3.6, gear: step(run.gear, t), thr: at(run.thr, t), brk: !!step(run.brk, t), rpm: at(run.rpm, t), long, lat, straight }
  }
  return { here, update }
}
