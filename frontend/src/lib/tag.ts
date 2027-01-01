import * as THREE from 'three'

/** A few letters on a slanted plate, always facing the camera. A solid plate has the colour as its ground, the other a strip of it. */
export function plate(text: string, color: string, solid: boolean, wide = 256) {
  const c = document.createElement('canvas'); c.width = wide; c.height = 96
  const x = c.getContext('2d')!, t = new THREE.Color(color), dark = t.r * 0.3 + t.g * 0.6 + t.b * 0.1 > 0.22
  x.fillStyle = solid ? color : '#0f1010d0'; x.beginPath(); x.moveTo(26, 6); x.lineTo(wide - 6, 6); x.lineTo(wide - 26, 90); x.lineTo(6, 90); x.fill()
  if (!solid) { x.fillStyle = color; x.fillRect(6, 78, wide - 30, 12) }
  x.font = '400 78px "League Gothic Variable", "Arial Narrow", sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = solid && dark ? '#0f1010' : '#f1efe9'; x.fillText(text, wide / 2, solid ? 52 : 44)
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false, transparent: true, fog: false, toneMapped: false })); s.renderOrder = 20
  return s
}
