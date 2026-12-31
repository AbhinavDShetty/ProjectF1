'use client'
import { useEffect, useRef } from 'react'
import * as THREE from 'three'

/** Evenly spaced points along an SVG path, centred and scaled to about ±1. */
function sample(d: string, n: number) {
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', d)
  const len = p.getTotalLength()
  const pts = Array.from({ length: n }, (_, i) => p.getPointAtLength((i / n) * len))
  const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y)
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2
  const k = 2 / Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
  return pts.map((q) => new THREE.Vector3((q.x - cx) * k, 0, (q.y - cy) * k))
}

/** The circuit as a wall of light with a pulse running round it. Drag to turn it. */
export default function Track3D({ path, color = '#ff3120', label }: { path: string; color?: string; label: string }) {
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = host.current!
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    } catch {
      el.dataset.flat = '' // no WebGL: the CSS shows the flat outline instead
      return
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    el.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera(32, 1, 0.1, 50)
    const world = new THREE.Group()
    scene.add(world)

    const N = 700
    const pts = sample(path, N)
    const H = 0.16
    const pos: number[] = [], uv: number[] = [], idx: number[] = []
    for (let i = 0; i <= N; i++) {
      const p = pts[i % N]
      pos.push(p.x, 0, p.z, p.x, H, p.z)
      uv.push(i / N, 0, i / N, 1)
      if (i < N) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
    }
    const wall = new THREE.BufferGeometry()
    wall.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    wall.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    wall.setIndex(idx)
    const uniforms = { c: { value: new THREE.Color(color) }, t: { value: 0 } }
    const glow = (alpha: string) => new THREE.ShaderMaterial({
      uniforms, transparent: true, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 u; void main(){ u=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: `uniform vec3 c; uniform float t; varying vec2 u;
        void main(){ float tail=pow(1.-fract(t-u.x),14.); ${alpha} }`,
    })
    const wallMat = glow('float a=pow(u.y,2.2)*(.28+.9*tail); gl_FragColor=vec4(mix(c,vec3(1.),tail*.35),a);')
    world.add(new THREE.Mesh(wall, wallMat))
    const tubeGeo = new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p.x, H, p.z)), true), N, 0.0075, 6, true)
    const tubeMat = glow('gl_FragColor=vec4(mix(c,vec3(1.),.15+.85*tail),.95);')
    world.add(new THREE.Mesh(tubeGeo, tubeMat))

    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    let turn = 0.5, drag: number | null = null, visible = true, raf = 0, last = 0
    const down = (e: PointerEvent) => { drag = e.clientX; el.setPointerCapture(e.pointerId) }
    const move = (e: PointerEvent) => { if (drag != null) { turn += (e.clientX - drag) * 0.006; drag = e.clientX; if (still) draw(0) } }
    const up = () => { drag = null }
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)

    function draw(dt: number) {
      if (drag == null) turn += dt * 0.12
      uniforms.t.value += dt * 0.16
      world.rotation.y = turn
      renderer.render(scene, cam)
    }
    const loop = (now: number) => {
      if (!visible) return
      draw(Math.min(0.05, (now - last) / 1000 || 0))
      last = now
      raf = requestAnimationFrame(loop)
    }
    const size = new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = el
      if (!w || !h) return
      renderer.setSize(w, h)
      cam.aspect = w / h
      const far = Math.max(3.6, 5.2 / cam.aspect)
      cam.position.set(0, far * 0.55, far)
      cam.lookAt(0, 0.02, 0)
      cam.updateProjectionMatrix()
      draw(0)
    })
    size.observe(el)
    const seen = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting
      cancelAnimationFrame(raf)
      if (visible && !still) { last = performance.now(); raf = requestAnimationFrame(loop) }
    })
    seen.observe(el)

    return () => {
      visible = false
      cancelAnimationFrame(raf)
      size.disconnect(); seen.disconnect()
      el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      wall.dispose(); tubeGeo.dispose(); wallMat.dispose(); tubeMat.dispose()
      renderer.dispose(); renderer.domElement.remove()
    }
  }, [path, color])

  return (
    <div className="track3d" ref={host} role="img" aria-label={`Outline of ${label}`}>
      <svg viewBox="0 0 500 500" aria-hidden><path d={path} /></svg>
    </div>
  )
}
