'use client'
import { useEffect, useRef } from 'react'

/** Wind-tunnel smoke behind the page: lines of air that part around the pointer. */
export default function Air() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = ref.current!, g = cv.getContext('2d')!
    // Phones get a still picture: the moving one costs battery and there is no pointer to react to.
    const calm = matchMedia('(prefers-reduced-motion: reduce), (pointer: coarse)').matches
    let w = 0, h = 0, raf = 0, last = 0, t = 0
    const body = { x: 0.72, y: 0.45, tx: 0.72, ty: 0.45, r: 0 }
    const size = () => { w = cv.width = innerWidth; h = cv.height = innerHeight; body.r = Math.min(150, w * 0.12); if (calm) draw() }
    const draw = () => {
      g.clearRect(0, 0, w, h)
      const cx = body.x * w, cy = body.y * h, R = body.r, gap = Math.max(26, h / 30), shift = (scrollY * 0.12) % gap
      for (let i = -2; i * gap < h + gap * 2; i++) {
        const y0 = i * gap - shift, id = Math.round((i * gap + scrollY * 0.12 - shift) / gap)
        const hot = ((id * 7919) % 11 + 11) % 11 === 0
        // One light runs along each line, at its own pace.
        const run = ((t * (0.05 + (((id * 31) % 7 + 7) % 7) * 0.012) + (((id * 17) % 10 + 10) % 10) / 10) % 1.3) * w
        g.beginPath()
        for (let x = 0; x <= w; x += 22) {
          const dx = x - cx, dy = y0 - cy || 0.01, d = dx * dx + dy * dy
          // Flow around a cylinder pushes lines aside; the wake behind it ripples.
          const push = (R * R * dy) / (d + R * R * 0.55)
          const wake = dx > 0 && Math.abs(dy) < R * 1.8 ? Math.sin(dx * 0.022 - t * 2.4 + dy * 0.03) * 9 * Math.exp(-dx / 620) * (1 - Math.abs(dy) / (R * 1.8)) : 0
          const y = y0 + push + wake + Math.sin(x * 0.004 + id + t * 0.25) * 3
          if (x) g.lineTo(x, y); else g.moveTo(x, y)
        }
        const s = g.createLinearGradient(run - 340, 0, run, 0), c = hot ? '255,49,32' : '241,239,233', lo = hot ? 0.14 : 0.055, hi = hot ? 0.65 : 0.22
        s.addColorStop(0, `rgba(${c},${lo})`); s.addColorStop(0.97, `rgba(${c},${hi})`); s.addColorStop(1, `rgba(${c},${lo})`)
        g.strokeStyle = s; g.lineWidth = hot ? 1.4 : 1; g.stroke()
      }
    }
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      if (now - last < 32) return // 30 frames a second is plenty for a background
      const dt = Math.min(0.1, (now - last) / 1000); last = now
      if (document.querySelector('.scene.lapping')) return // hidden behind the lap view
      t += dt
      body.x += (body.tx - body.x) * dt * 2.2; body.y += (body.ty - body.y) * dt * 2.2
      draw()
    }
    const move = (e: PointerEvent) => { if (e.pointerType === 'mouse') { body.tx = e.clientX / w; body.ty = e.clientY / h } }
    const vis = () => { cancelAnimationFrame(raf); if (!document.hidden && !calm) raf = requestAnimationFrame(loop) }
    size(); vis()
    addEventListener('resize', size); addEventListener('pointermove', move, { passive: true }); document.addEventListener('visibilitychange', vis)
    return () => { cancelAnimationFrame(raf); removeEventListener('resize', size); removeEventListener('pointermove', move); document.removeEventListener('visibilitychange', vis) }
  }, [])
  return <canvas ref={ref} className="air" aria-hidden />
}
