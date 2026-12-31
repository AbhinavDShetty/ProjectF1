import * as THREE from 'three'

/** Reads the car model in `public/car`, made by backend/scripts/pack_car.py. */
export type Mat = { name: string; shader: string; blend: number; test: number; depth: number; p: Record<string, number>; tex: Record<string, string>; paint?: string | null; tyre?: boolean }
type Keep = <T extends { dispose(): void }>(x: T) => T

const got = async (url: string) => { const r = await fetch(url); if (!r.ok) throw new Error(url); return r }

/** Pictures by id, loaded together up front. `large` is for standing next to the car. */
export async function album(ids: Iterable<string>, large: boolean, keep: Keep) {
  const bits = new Map(await Promise.all([...new Set(ids)].map(async (id) => {
    const b = await (await got(`/car/${large ? 'l' : 's'}/${id}.webp`)).blob()
    // Alpha here is often a paint mask, so the colour under it must come through untouched.
    return [id, await createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })] as const
  })))
  bits.forEach((b) => keep({ dispose: () => b.close() }))
  const made = new Map<string, THREE.Texture>()
  return (id: string | undefined, colour: boolean) => {
    const b = id ? bits.get(id) : undefined
    if (!b) return null
    const k = id + (colour ? 'c' : ''), had = made.get(k)
    if (had) return had
    const t = keep(new THREE.Texture(b))
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.flipY = false; t.needsUpdate = true
    if (colour) t.colorSpace = THREE.SRGBColorSpace
    made.set(k, t); return t
  }
}

/** A three.js material that follows the source material's own rules for detail layers and cut-outs. */
export function material(m: Mat, pic: Awaited<ReturnType<typeof album>>, keep: Keep) {
  const p = m.p, sh = m.shader, multi = /MultiMap/.test(sh), blend = m.blend === 1, mirror = (p.fresnelMaxLevel ?? 0) > 0.25
  const map = pic(m.tex.Diffuse, true), normal = pic(m.tex.Normal, false), maps = multi ? pic(m.tex.Maps, false) : null
  // The source lights in display space with an ambient and a sun share; together they set how bright the picture shows.
  const k = Math.min(1.15, Math.pow(((p.ksAmbient ?? 0.35) + (p.ksDiffuse ?? 0.3)) / 0.72, 1.3))
  // A tight, strong highlight reads as a smooth surface; no highlight at all as a rough one.
  const shine = Math.min(1, (p.ksSpecular ?? 0) * 2.2), rough = 1 - shine * (1 - Math.pow(2 / ((p.ksSpecularEXP ?? 10) + 2), 0.25))
  const mat = keep(new THREE.MeshPhysicalMaterial({
    name: m.name, map, normalMap: normal, color: new THREE.Color(k, k, k), roughness: mirror ? Math.min(rough, 0.28) : Math.max(0.22, rough), metalness: 0,
    transparent: blend, depthWrite: !blend || !/glass/i.test(m.name), ...(blend ? { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 } : {}),
  }))
  const cut = !blend && (m.test === 1 || m.blend === 2)
  if (cut) { mat.alphaTest = Math.max(0.2, Math.min(0.6, p.ksAlphaRef || 0.5)); mat.alphaToCoverage = true }
  if (m.depth === 2) mat.depthTest = false
  const detail = multi && p.useDetail && (p.detailUVMultiplier ?? 0) > 0 ? pic(m.tex.Detail, true) : null, bumps = detail && /NMDetail/.test(sh) ? pic(m.tex.NormalDetail, false) : null
  const code = ['car', !!map, !!normal, !!maps, !!detail, !!bumps, cut, blend].join()
  // Numbers go in as inputs, so all materials share a handful of compiled programs.
  const uni = { mapsT: { value: maps }, dt: { value: detail }, dn: { value: bumps }, q: { value: new THREE.Vector3(p.detailUVMultiplier ?? 1, p.detailNormalBlend ?? 0.5, p.normalUVMultiplier || 1) } }
  mat.userData.pics = [maps, detail, bumps].filter(Boolean)
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uni)
    const paint = ['vec4 dc = texture2D(map, vMapUv);']
    if (cut) paint.push('{ vec2 px = vMapUv * vec2(textureSize(map, 0)); float mip = max(0., .5 * log2(max(dot(dFdx(px), dFdx(px)), dot(dFdy(px), dFdy(px))))); dc.a *= 1. + mip * .22; }') // keep small print from thinning out far away
    if (detail) paint.push('dc.rgb *= mix(texture2D(dt, vMapUv * q.x).rgb, vec3(1.), dc.a);')
    paint.push(blend || cut ? 'diffuseColor *= dc;' : 'diffuseColor.rgb *= dc.rgb;')
    let f = s.fragmentShader.replace('#include <map_fragment>', map ? paint.join('\n') : '')
    if (maps) f = f.replace('#include <roughnessmap_fragment>', 'vec3 mq = texture2D(mapsT, vMapUv).rgb; float roughnessFactor = mix(1., roughness, clamp(mq.r * mix(.5, 1., mq.g) * 1.15, 0., 1.));')
    if (normal) f = f.replace('#include <normal_fragment_maps>', `vec3 mapN = texture2D(normalMap, vNormalMapUv * q.z).xyz * 2. - 1.;
      ${bumps ? 'mapN.xy += (texture2D(dn, vNormalMapUv * q.x).xy * 2. - 1.) * q.y;' : ''}
      mapN.xy *= normalScale; normal = normalize(tbn * mapN);`)
    s.fragmentShader = 'uniform sampler2D mapsT, dt, dn; uniform vec3 q;\n' + f
  }
  mat.customProgramCacheKey = () => code
  return mat
}

/** All shapes, unpacked. */
export const shapes = async () => new Response((await got('/car/shapes.bin')).body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()

/** One stored shape: positions in tenths of a millimetre, picture places, normals, then triangles, each axis on its own. */
export function shape(data: ArrayBuffer, nv: number, ni: number, at: number, [u0, v0, du, dv]: number[]) {
  const P = new Int16Array(data, at, nv * 3), U = new Uint16Array(data, at + nv * 6, nv * 2), N = new Int8Array(data, at + nv * 10, nv * 3), I = new Uint16Array(data, at + nv * 13 + (nv & 1), ni)
  const p = new Float32Array(nv * 3), n = new Int8Array(nv * 4), u = new Float32Array(nv * 2)
  for (let i = 0; i < nv; i++) {
    for (let k = 0; k < 3; k++) { p[i * 3 + k] = P[k * nv + i] / 10000; n[i * 4 + k] = N[k * nv + i] }
    u[i * 2] = u0 + U[i] * du; u[i * 2 + 1] = v0 + U[nv + i] * dv
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.BufferAttribute(u, 2)); g.setAttribute('normal', new THREE.BufferAttribute(n, 4, true)); g.setIndex(new THREE.BufferAttribute(I, 1))
  return g
}
