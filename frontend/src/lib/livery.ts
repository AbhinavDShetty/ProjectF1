import * as THREE from 'three'

/**
 * Real liveries for the one car shape we have. Each picture in `public/car/paint` holds the car from above, then its right and
 * left flank, laid out from the teams' official car pictures. 2026 has one per driver; older seasons one per team, numbered here.
 */
export type Livery = { key: string; map: THREE.Texture; lid: string; trim: string }
export type Wearer = { year: number; team: string; code: string; number: number; color: string }

const TEAM: [RegExp, string][] = [[/mercedes/i, 'mercedes'], [/ferrari/i, 'ferrari'], [/mclaren/i, 'mclaren'], [/racing bulls|^rb$|rb f1|alphatauri/i, 'racing-bulls'], [/red bull/i, 'red-bull'], [/alpine/i, 'alpine'], [/aston/i, 'aston-martin'], [/williams/i, 'williams'], [/haas/i, 'haas'], [/audi|sauber|alfa/i, 'sauber'], [/cadillac/i, 'cadillac']]
/** Who drives what in 2026. The first of each team stands in for a driver we have no picture of. */
const NOW: Record<string, string[]> = { mercedes: ['RUS', 'ANT'], ferrari: ['LEC', 'HAM'], mclaren: ['NOR', 'PIA'], 'racing-bulls': ['LAW', 'LIN', 'TSU'], 'red-bull': ['VER', 'HAD', 'LAW'], alpine: ['GAS', 'COL'], 'aston-martin': ['ALO', 'STR'], williams: ['ALB', 'SAI'], haas: ['BEA', 'OCO', 'CAM'], sauber: ['HUL', 'BOR'], cadillac: ['BOT', 'PER'] }
/** Race number on the nose: colour, edge, metres from the middle of the car, length and width in metres. */
const NUM: Record<string, [string, string, number?, number?, number?]> = {
  '2025-mclaren': ['#141416', ''], '2025-mercedes': ['#121416', ''], '2025-red-bull': ['#e0202c', ''], '2025-ferrari': ['#ffffff', ''], '2025-williams': ['#f2f4f8', ''], '2025-racing-bulls': ['#1a2f9c', ''], '2025-aston-martin': ['#ffffff', ''], '2025-haas': ['#141416', ''], '2025-sauber': ['#0d0f10', ''], '2025-alpine': ['#ffffff', ''],
  '2024-mclaren': ['#85898d', '', 1.18, 0.25, 0.3], '2024-mercedes': ['#141618', '#f2f4f4', 1.12, 0.25, 0.34], '2024-red-bull': ['#e8202c', '', 1.19, 0.23, 0.24], '2024-ferrari': ['#ffffff', '#f5d61a', 1.26, 0.21, 0.32], '2024-williams': ['#dfe3ea', '', 1.54, 0.16, 0.27], '2024-racing-bulls': ['#e8202c', '#ffffff', 1.31, 0.22, 0.26], '2024-aston-martin': ['#ffffff', '', 1.24, 0.24, 0.26], '2024-haas': ['#dcdcdc', '', 1.46, 0.18, 0.32], '2024-sauber': ['#20e020', '#101214', 1.34, 0.22, 0.36], '2024-alpine': ['#3a3a3e', '#f4b6d2', 1.51, 0.19, 0.23],
  '2023-mclaren': ['#141416', ''], '2023-mercedes': ['#f0f2f2', ''], '2023-red-bull': ['#e0202c', ''], '2023-ferrari': ['#ffffff', ''], '2023-williams': ['#f2f4f8', ''], '2023-racing-bulls': ['#f1f1f2', ''], '2023-aston-martin': ['#ffffff', ''], '2023-haas': ['#ffffff', ''], '2023-sauber': ['#ffffff', ''], '2023-alpine': ['#f48fc6', ''],
}
/** Main and second colour of each driver's helmet. */
const LID: Record<string, string> = {
  ALB: 'f2f2f2 d4202a', ALO: '1f5fd0 f6d21a', ANT: 'e9ecef 00c9ae', BEA: 'f3f3f3 e0202a', BOR: 'f5d90a 1a8a3c', BOT: '1f6fe0 ffffff', COL: '74c3ec ffffff', CAM: '101216 e0202a', GAS: 'f4f4f4 2070d8', HAD: 'f2f2f2 2040c0', HAM: 'f7e012 101010', HUL: 'f2f4f0 b8e01c', LAW: '101418 d8dce0', LEC: 'f0f0f0 d4101c', LIN: '1b3fb4 ffffff', NOR: 'd8f020 101010',
  OCO: 'f0f0f0 e0202a', PIA: '2a2c34 ff8010', PER: 'e8e8ea 1a8a3c', RUS: '12389c 00c9ae', SAI: 'e0202a f6d21a', STR: 'f2f2f2 d8202a', VER: 'f2f2f2 e0202a', TSU: 'f4f4f4 e0202a', RIC: '2b6fd6 f59a1a', MAG: 'f2f2f2 d8202a', ZHO: '1d1f26 e0202a', DEV: 'f58a1a 2050b0', SAR: '1f4fb8 e0202a', DOO: 'f2f2f2 1f8a4c',
}

/** Where a livery's numbers and places sit: the picture is 1280 x 1024, the plan fills the top 496 rows. */
const W = 1280, PX = W / 6, PLAN = 496

async function paint(file: string, number: number | null) {
  const r = await fetch(`/car/paint/${file}.webp`); if (!r.ok) throw new Error('no livery ' + file)
  const pic = await createImageBitmap(await r.blob()), c = document.createElement('canvas'); c.width = W; c.height = 1024
  const x = c.getContext('2d')!; x.drawImage(pic, 0, 0); pic.close()
  if (number != null) {
    const [fill, edge, z = 1.34, long = 0.2, wide = 0.27] = NUM[file], text = String(number)
    x.font = 'italic 900 100px "Arial Black", Arial, sans-serif'; x.textBaseline = 'alphabetic'
    const m = x.measureText(text), w = m.actualBoundingBoxRight + m.actualBoundingBoxLeft, h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent, room = wide * (text.length === 1 ? 0.55 : 1)
    // Numbers are read from in front of the car, so their tops point to the back.
    x.translate((z / 6 + 0.5) * W, PLAN / 2); x.rotate(-Math.PI / 2); x.scale((room * PX) / w, (long * PX) / h); x.translate(m.actualBoundingBoxLeft - w / 2, m.actualBoundingBoxAscent - h / 2)
    if (edge) { x.strokeStyle = edge; x.lineWidth = 12; x.lineJoin = 'round'; x.strokeText(text, 0, 0) }
    x.fillStyle = fill; x.fillText(text, 0, 0)
  }
  const t = new THREE.CanvasTexture(c); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8
  return t
}

const had = new Map<string, Promise<Livery>>()
/** The paint a driver raced in that season, or nothing for a team we have no pictures of. */
export function liveryOf(w: Wearer): Promise<Livery | null> {
  const team = TEAM.find(([r]) => r.test(w.team))?.[1], year = Math.max(2023, Math.min(2026, w.year))
  if (!team || (team === 'cadillac' && year < 2026)) return Promise.resolve(null)
  const who = NOW[team].includes(w.code) ? w.code : NOW[team][0], file = year === 2026 ? `2026-${who}${who === 'LAW' && team === 'red-bull' ? 'R' : ''}` : `${year}-${team}`, key = `${file}-${w.number}`
  let p = had.get(key)
  if (!p) {
    const [lid, trim] = (LID[w.code] ?? `f2f2f2 ${w.color.replace('#', '')}`).split(' ')
    p = paint(file, year === 2026 ? null : w.number).then((map) => ({ key, map, lid: '#' + lid, trim: '#' + trim }))
    had.set(key, p); p.catch(() => had.delete(key))
  }
  return p.catch((e) => { console.error(e); return null })
}

/** Which part of the picture a material takes its paint from: 1 is the body, which also uses the flanks. 0 is not painted. */
export const painted = (name: string) => (/^mercedes_paint$/.test(name) ? 1 : /^mercedes_wing$|paint_halo|paint_detail|^TCAM$/.test(name) ? 2 : 0)
/** Mercedes' own stickers, which no other car wears. */
export const sticker = (name: string) => /^mercedes_(decal|number)|^EXT_Decals$/.test(name)

/** Looks up the paint for a place on the car, in metres with the nose towards +z. */
export const WORN = `
vec3 worn(sampler2D t, vec3 p, vec3 n, float body) {
  float u = p.z / 6. + .5;
  vec3 top = texture2D(t, vec2(u, clamp(.5 - p.x * ${(PX / PLAN).toFixed(5)}, .004, .996) * .484375)).rgb;
  float s = clamp(1. - p.y / 1.2375, .01, .99) * .2578125, side = body * smoothstep(.55, .72, abs(n.x)) * (1. - smoothstep(.8, 1.05, p.z));
  vec3 right = texture2D(t, vec2(u, .484375 + s)).rgb, left = texture2D(t, vec2(u, .7421875 + s)).rgb;
  return mix(top, p.x > 0. ? left : right, side);
}
`
