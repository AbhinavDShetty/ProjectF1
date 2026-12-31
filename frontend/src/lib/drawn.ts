import * as THREE from 'three'

/** Small tiling pictures drawn in code, shared by the tracks we build ourselves. */
export const rand = (n: number) => { const x = Math.sin(n * 91.7) * 43758.5453; return x - Math.floor(x) }

export function draw(w: number, h: number, f: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas'); c.width = w; c.height = h
  f(c.getContext('2d')!)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace
  return t
}

/** Three-beam steel barrier, 4 m long. */
export const railPicture = () => draw(256, 128, (g) => {
  g.fillStyle = '#6f7478'; g.fillRect(0, 0, 256, 128)
  for (let r = 0; r < 3; r++) { const y = 4 + r * 41, q = g.createLinearGradient(0, y, 0, y + 38); [['0', '#8f9599'], ['.18', '#d2d6d8'], ['.36', '#8b9195'], ['.5', '#5b6064'], ['.64', '#8b9195'], ['.82', '#cfd3d5'], ['1', '#6e7377']].forEach(([a, c]) => q.addColorStop(+a, c)); g.fillStyle = q; g.fillRect(0, y, 256, 38); g.fillStyle = '#2c2f31'; g.fillRect(0, y + 38, 256, 3) }
  g.fillStyle = '#0004'; g.fillRect(0, 0, 5, 128); g.fillStyle = '#3a3d3f'; for (let r = 0; r < 3; r++) for (const x of [14, 26]) { g.beginPath(); g.arc(x, 23 + r * 41, 2.4, 0, 7); g.fill() }
})

/** Stacked tyres, two wide and four high. `plain` leaves out the painted row. */
export const tyrePicture = (plain = false) => draw(128, 128, (g) => {
  g.fillStyle = '#0a0a0b'; g.fillRect(0, 0, 128, 128)
  for (let c = 0; c < 2; c++) for (let r = 0; r < 4; r++) { const q = g.createLinearGradient(c * 64, 0, c * 64 + 64, 0); const [a, b] = plain ? ['#8a8a8c', '#ffffff'] : ['#0c0c0d', '#3c3d3f']; q.addColorStop(0, a); q.addColorStop(0.45, b); q.addColorStop(1, a); g.fillStyle = q; g.beginPath(); g.roundRect(c * 64 + 2, r * 32 + 2, 60, 28, 9); g.fill() }
  if (!plain) { g.fillStyle = '#d8d6d0'; g.fillRect(0, 34, 64, 28); g.fillStyle = '#b8130a'; g.fillRect(64, 34, 64, 28); g.fillStyle = '#0003'; g.fillRect(0, 54, 128, 8) }
})

export const wirePicture = () => draw(64, 64, (g) => { g.clearRect(0, 0, 64, 64); g.strokeStyle = '#c4cacd'; g.lineWidth = 2.4; g.beginPath(); for (const o of [-64, -32, 0, 32, 64]) { g.moveTo(o, 0); g.lineTo(o + 64, 64); g.moveTo(o + 64, 0); g.lineTo(o, 64) } g.stroke() })

/** Sixteen rows of seated people. */
export const crowdPicture = () => draw(1024, 512, (g) => {
  let n = 1; const r01 = () => rand(n++ * 0.37)
  g.fillStyle = '#4b4f53'; g.fillRect(0, 0, 1024, 512); const shirt = ['#b3281d', '#d06a18', '#f2f0ea', '#1c3fae', '#15171a', '#00a88f', '#e8c21a', '#8b9096', '#b8c2cc', '#0b5a4c']
  for (let r = 0; r < 16; r++) { g.fillStyle = '#7d8184'; g.fillRect(0, r * 32 + 24, 1024, 5); g.fillStyle = '#0006'; g.fillRect(0, r * 32 + 29, 1024, 3); for (let x = 0; x < 27; x++) { if (r01() < 0.18) continue; const a = x * 37.9 + 6 + r01() * 7, y = r * 32 + 3 + r01() * 3; g.fillStyle = shirt[(r01() * shirt.length) | 0]; g.beginPath(); g.ellipse(a + 13, y + 16, 13, 9, 0, 0, 7); g.fill(); g.fillStyle = '#0003'; g.beginPath(); g.ellipse(a + 13, y + 21, 11, 4, 0, 0, 7); g.fill(); g.fillStyle = ['#c99a78', '#9c6847', '#6b412a', '#2c211b', '#d9d5cc', '#b3140a'][(r01() * 6) | 0]; g.beginPath(); g.arc(a + 13, y + 9, 6.5, 0, 7); g.fill() } }
})

/** Four by four windows on a pale wall. */
export const housePicture = () => draw(512, 512, (g) => {
  g.fillStyle = '#d9d5cc'; g.fillRect(0, 0, 512, 512)
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const a = x * 128, b = y * 128, k = rand(x * 7 + y * 31), q = g.createLinearGradient(a, b, a + 90, b + 128)
    q.addColorStop(0, k > 0.6 ? '#7f95a5' : '#4a5966'); q.addColorStop(1, '#1f282f'); g.fillStyle = '#a9a59c'; g.fillRect(a + 16, b + 22, 96, 78); g.fillStyle = q; g.fillRect(a + 21, b + 27, 86, 68); g.fillStyle = '#d0ccc3'; g.fillRect(a + 62, b + 27, 4, 68); g.fillStyle = '#0002'; g.fillRect(a, b + 120, 128, 5)
  }
})

/** Ribbed metal roofing. */
export const roofPicture = () => draw(64, 64, (g) => {
  g.fillStyle = '#e6e8e8'; g.fillRect(0, 0, 64, 64)
  for (let x = 0; x < 64; x += 16) { const q = g.createLinearGradient(x, 0, x + 16, 0); q.addColorStop(0, '#0005'); q.addColorStop(0.18, '#fff6'); q.addColorStop(0.4, '#0000'); g.fillStyle = q; g.fillRect(x, 0, 16, 64) }
  g.fillStyle = '#0002'; g.fillRect(0, 0, 64, 1.5)
})

/** Crossed pictures of four kinds of tree, in blocks so the ones out of view cost nothing. `list[kind]` holds [x, foot, z, height, width, turn]. */
export function grove(group: THREE.Object3D, keep: <T extends { dispose(): void }>(x: T) => T, leaves: THREE.Texture, list: number[][][], leaf = [102, 112, 58]) {
  const own = new THREE.Color().setRGB(leaf[0] / 255, leaf[1] / 255, leaf[2] / 255, THREE.SRGBColorSpace), usual = new THREE.Color().setRGB(102 / 255, 112 / 255, 58 / 255, THREE.SRGBColorSpace), mild = (a: number, b: number) => Math.max(0.7, Math.min(1.5, (a / b) * 1.25)), tint = [mild(own.r, usual.r), mild(own.g, usual.g), mild(own.b, usual.b)]
  const mat = keep(new THREE.MeshLambertMaterial({ map: leaves, alphaTest: 0.3, alphaToCoverage: true, side: THREE.DoubleSide }))
  mat.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;') }
  const UP = new THREE.Vector3(0, 1, 0), turn = new THREE.Quaternion(), at = new THREE.Vector3(), size = new THREE.Vector3(), c = new THREE.Color(), t = new THREE.Matrix4()
  list.forEach((some, a) => {
    if (!some.length) return
    const pos: number[] = [], uv: number[] = [], nor: number[] = [], ix: number[] = []
    for (let k = 0; k < 3; k++) { const c = Math.cos((k * Math.PI) / 3) / 2, d = Math.sin((k * Math.PI) / 3) / 2, b = k * 4; for (const [s, y] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) { pos.push(c * s, y, d * s); uv.push((a + (s + 1) / 2) / 4, y); nor.push(c * s * 0.9, 0.75, d * s * 0.9) } ix.push(b, b + 1, b + 2, b, b + 2, b + 3) }
    const g = keep(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(ix)
    const blocks = new Map<string, number[][]>()
    for (const q of some) { const k = `${Math.floor(q[0] / 160)},${Math.floor(q[2] / 160)}`; (blocks.get(k) ?? blocks.set(k, []).get(k)!).push(q) }
    let i = 0
    for (const near of blocks.values()) {
      const m = keep(new THREE.InstancedMesh(g, mat, near.length))
      near.forEach((q, j) => { m.setMatrixAt(j, t.compose(at.set(q[0], q[1], q[2]), turn.setFromAxisAngle(UP, q[5]), size.set(q[4], q[3], q[4]))); const b = 0.72 + rand(++i + a * 99) * 0.42; m.setColorAt(j, c.setRGB(b * (0.56 + rand(i + 9) * 0.18) * tint[0], b * 0.86 * tint[1], b * 0.62 * tint[2])) })
      m.computeBoundingSphere(); m.castShadow = true; group.add(m)
    }
  })
}

/** Faint wear for painted surfaces, almost white so the paint keeps its colour. */
export const wornPicture = () => draw(256, 256, (g) => {
  g.fillStyle = '#fff'; g.fillRect(0, 0, 256, 256)
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(40,38,34,${rand(i) * 0.09})`; const r = 1 + rand(i + 0.3) * 7; g.beginPath(); g.ellipse(rand(i + 0.1) * 256, rand(i + 0.2) * 256, r, r * 0.5, 0, 0, 7); g.fill() }
})
