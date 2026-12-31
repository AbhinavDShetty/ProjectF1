'use client'
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { buildCar, F1Car } from '../lib/car'
import { buildModCar, LIVERIES, Who } from '../lib/modCar'
import Select from './Select'

/** Camera places for each part: [angle, height, distance], then the point looked at. */
const PARTS: [string, [number, number, number], [number, number, number], string][] = [
  ['Whole car', [0.75, 1.9, 7.2], [0, 0.4, 0], 'The 2026 cars are 200 mm shorter between the axles (3,400 mm at most), 100 mm narrower (1,900 mm) and 30 kg lighter (768 kg minimum) than in 2025.'],
  ['Front wing', [0.55, 1.1, 2.9], [0, 0.2, 2.3], 'Its flaps move. They sit steep in corners for front grip and flatten on straights together with the rear wing, so the car stays balanced as drag falls.'],
  ['Rear wing', [2.6, 1.5, 3], [0, 0.8, -2.1], 'The upper element opens on straights for every driver on every lap. That replaces DRS, which only opened within a second of the car ahead.'],
  ['Floor and diffuser', [2.5, 0.5, 3], [0, 0.2, -1.4], 'Air speeds up in the narrow gap under the car, which lowers its pressure and pulls the car down. The diffuser at the back slows that air again. 2026 floors are flatter than the 2022 to 2025 tunnels.'],
  ['Power unit', [1.75, 1.7, 3.4], [0, 0.6, -1.1], 'A 1.6 litre turbo V6 making about 400 kW, plus a 350 kW electric motor on the crankshaft. The second motor that used to sit on the turbo is gone.'],
  ['Halo and cockpit', [0.8, 1.35, 2.3], [0, 0.75, 0.05], 'The titanium halo protects the head from wheels and barriers. The driver sits almost lying down, with feet higher than hips.'],
  ['Suspension', [0.95, 0.75, 2.1], [0.45, 0.35, 1.7], 'Two wishbones hold each wheel. Their shapes also steer the front wheels’ dirty air away from the floor.'],
  ['Tyres and brakes', [1.35, 0.55, 2], [0.8, 0.35, 1.7], '18 inch wheels, with treads 25 mm narrower at the front and 30 mm at the rear than in 2025. Carbon brakes share the work at the back with the electric motor, which recovers energy.'],
]

export default function CarView() {
  const host = useRef<HTMLDivElement>(null), want = useRef(0), [part, setPart] = useState(0), [wings, setWings] = useState(false), open = useRef(false)
  const [who, setWho] = useState<Who>('russell'), [livery, setLivery] = useState('01'), [state, setState] = useState('Loading the car'), paintJob = useRef((_w: Who, _l: string) => {})
  useEffect(() => { paintJob.current(who, livery) }, [who, livery])
  const wake = useRef(() => {})
  want.current = part; open.current = wings
  useEffect(() => { wake.current() }, [part, wings])
  useEffect(() => {
    const el = host.current!, calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    let r: THREE.WebGLRenderer
    try { r = new THREE.WebGLRenderer({ antialias: true, alpha: true }) } catch { setState('This browser cannot show 3D.'); return }
    r.setPixelRatio(Math.min(2, devicePixelRatio)); r.shadowMap.enabled = true; el.append(r.domElement)
    const sc = new THREE.Scene(), cam = new THREE.PerspectiveCamera(36, 1, 0.1, 60), pm = new THREE.PMREMGenerator(r), env = pm.fromScene(new RoomEnvironment(), 0.04)
    sc.environment = env.texture; sc.environmentIntensity = 0.55; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 0.85
    let m: F1Car | null = null, turn = 0, gone = false
    const large = innerWidth > 960 && !matchMedia('(pointer: coarse)').matches
    paintJob.current = (w, l) => {
      const mine = ++turn
      buildModCar(w, l, 'SOFT', large).catch((e) => { console.error(e); return buildCar('Mercedes', '#aeb4b8', 'SOFT', w === 'russell' ? 63 : 12) }).then((c) => { if (gone || mine !== turn) return c.dispose(); if (m) { sc.remove(m.car); m.dispose() } m = c; sc.add(c.car); setState(''); if (calm) paint(performance.now()) }, () => { if (!gone) setState('The car model did not load. Reload the page to try again.') })
    }
    paintJob.current('russell', '01')
    const sun = new THREE.DirectionalLight('#fff4e6', 2.6); sun.position.set(3, 7, 4); sun.castShadow = true; Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4 }); sun.shadow.mapSize.set(1024, 1024); sun.shadow.bias = -0.0008
    const g = new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), gm = new THREE.ShadowMaterial({ opacity: 0.6 }), floor = new THREE.Mesh(g, gm); floor.receiveShadow = true
    const grid = new THREE.GridHelper(20, 40, '#4a2a25', '#2a2b2b'); grid.position.y = -0.003
    sc.add(sun, new THREE.HemisphereLight('#cfd8e0', '#30221e', 0.35), floor, grid)
    const pos = new THREE.Vector3(...PARTS[0][1]), aim = new THREE.Vector3(...PARTS[0][2]), to = new THREE.Vector3()
    let raf = 0, last = 0, spin = 0, off = 0, drag: { x: number } | null = null, seen = true
    const paint = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000), p = PARTS[want.current], f = calm ? 1 : 1 - Math.exp(-dt * 3.5); last = now
      if (!calm && !want.current && !drag) spin += dt * 0.22
      if (want.current) spin += (Math.round(spin / (Math.PI * 2)) * Math.PI * 2 - spin) * f
      pos.lerp(to.set(...p[1]), f); aim.lerp(to.set(...p[2]), f)
      const a = pos.x + spin + off, d = pos.z * Math.max(1, 1.5 / cam.aspect)
      cam.position.set(aim.x + Math.sin(a) * d, aim.y + pos.y, aim.z + Math.cos(a) * d); cam.lookAt(aim)
      m?.set(0, calm ? 1 : dt, 0, false, 0, 0, open.current); r.render(sc, cam)
    }
    const loop = (t: number) => { paint(t); raf = requestAnimationFrame(loop) }
    const go = () => { cancelAnimationFrame(raf); if (calm) paint(performance.now()); else if (seen) { last = performance.now(); raf = requestAnimationFrame(loop) } }
    wake.current = () => { off = 0; if (calm) paint(performance.now()) }
    const ro = new ResizeObserver(() => { r.setSize(el.clientWidth, el.clientHeight); cam.aspect = el.clientWidth / el.clientHeight; cam.updateProjectionMatrix(); paint(performance.now()) }); ro.observe(el)
    const io = new IntersectionObserver((e) => { seen = e[0].isIntersecting; if (seen) go(); else cancelAnimationFrame(raf) }); io.observe(el)
    const dn = (e: PointerEvent) => { drag = { x: e.clientX }; el.setPointerCapture(e.pointerId) }, mv = (e: PointerEvent) => { if (drag) { off -= (e.clientX - drag.x) * 0.008; drag.x = e.clientX; if (calm) paint(performance.now()) } }, up = () => { drag = null }
    el.addEventListener('pointerdown', dn); el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
    return () => { gone = true; paintJob.current = () => {}; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); wake.current = () => {}; m?.dispose(); env.dispose(); pm.dispose(); g.dispose(); gm.dispose(); grid.dispose(); r.dispose(); r.domElement.remove(); el.removeEventListener('pointerdown', dn); el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
  }, [])
  return (
    <div className="carview">
      <div className="stagecar" ref={host} role="img" aria-label="3D model of a 2026 Formula 1 car. Drag to turn it.">{state ? <p className="loading">{state}</p> : null}</div>
      <div>
        <div className="tabs" role="group" aria-label="Part of the car">{PARTS.map(([n], i) => <button key={n} aria-pressed={i === part} onClick={() => setPart(i)}>{n}</button>)}</div>
        <p aria-live="polite">{PARTS[part][3]}</p>
        <Select label="Driver" value={who} options={[{ value: 'russell', label: 'George Russell' }, { value: 'antonelli', label: 'Kimi Antonelli' }]} onChange={setWho} />
        <Select label="Livery" value={livery} options={LIVERIES.map(([v, , label]) => ({ value: v, label }))} onChange={setLivery} />
        <button className="mini" aria-pressed={wings} onClick={() => setWings(!wings)}>{wings ? 'Close the wings' : 'Open the wings'}</button>
      </div>
    </div>
  )
}
