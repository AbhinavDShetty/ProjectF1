import * as THREE from 'three'

/**
 * Full circuit and car models kept only on this computer (see backend/scripts/bring_track.py).
 * They are never part of the published site; `LOCAL_MODELS` is empty there and none of this loads.
 */
export type Mat = { name: string; shader: string; blend: number; test: number; depth: number; p: Record<string, number> & { glow?: number[] }; tex: Record<string, string>; paint?: string | null; tyre?: boolean }
export type Pics = Record<string, [string, number, number, number, number[]]>

export const localModels = (): string[] => (process.env.LOCAL_MODELS || '').split(',').filter(Boolean)

/** Whether this graphics card reads the pictures as stored. Most phones do not. */
export function canRead() {
  const g = document.createElement('canvas').getContext('webgl2')
  const ok = !!g?.getExtension('WEBGL_compressed_texture_s3tc') && !!g.getExtension('WEBGL_compressed_texture_s3tc_srgb') && !!g.getExtension('EXT_texture_compression_bptc') && !!g.getExtension('EXT_texture_compression_rgtc')
  g?.getExtension('WEBGL_lose_context')?.loseContext()
  return ok
}

export const bytes = async (url: string) => { const r = await fetch(url); if (!r.ok) throw new Error(url); return r.arrayBuffer() }

const FORMAT: Record<string, THREE.CompressedPixelFormat> = { dxt1: THREE.RGBA_S3TC_DXT1_Format, dxt3: THREE.RGBA_S3TC_DXT3_Format, dxt5: THREE.RGBA_S3TC_DXT5_Format, bc5: THREE.RED_GREEN_RGTC2_Format, bc7: THREE.RGBA_BPTC_Format }

/** Pictures by id from one downloaded file, sent to the graphics card already compressed. */
export function album(data: ArrayBuffer, table: Pics, keep: <T extends { dispose(): void }>(x: T) => T) {
  const made = new Map<string, THREE.CompressedTexture>()
  return (id: string | undefined, colour: boolean) => {
    if (!id || !table[id]) return null
    const k = id + (colour ? 'c' : ''), had = made.get(k)
    if (had) return had
    const [kind, w, h, from, sizes] = table[id]
    let o = from
    const mips = sizes.map((n, i) => { const m = { data: new Uint8Array(data, o, n), width: Math.max(1, w >> i), height: Math.max(1, h >> i) }; o += n; return m })
    const t = keep(new THREE.CompressedTexture(mips, w, h, FORMAT[kind]))
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = mips.length > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter
    t.anisotropy = 8; t.generateMipmaps = false
    // Two-channel pictures have no sRGB form and are only used for surface bumps.
    if (colour && kind !== 'bc5') t.colorSpace = THREE.SRGBColorSpace
    t.userData.two = kind === 'bc5'; t.needsUpdate = true
    // The last, smallest step holds the average colour. Pure key green marks a board the game would play video on.
    const end = mips[mips.length - 1].data, b = kind === 'dxt1' ? 0 : 8, c = end[b] | (end[b + 1] << 8)
    t.userData.key = /dxt/.test(kind) && c >> 11 < 16 && ((c >> 5) & 63) > 47 && (c & 31) < 15
    made.set(k, t); return t
  }
}

/** A three.js material that follows the source material's own rules for layers, detail and cut-outs. */
export function material(m: Mat, pic: ReturnType<typeof album>, keep: <T extends { dispose(): void }>(x: T) => T, car = false) {
  const p = m.p, sh = m.shader, leaf = /ksTree|ksGrass/.test(sh), layered = /Multilayer/i.test(sh), multi = /MultiMap|Skinned/.test(sh), blend = m.blend === 1
  const mirror = /Refl/.test(sh) || (p.fresnelMaxLevel ?? 0) > 0.25
  const map = pic(m.tex.Diffuse, true), normal = pic(m.tex.Normal, false), maps = multi ? pic(m.tex.Maps, false) : null
  // The source lights in display space with an ambient and a sun share; together they set how bright the picture shows.
  const amb = p.ksAmbient ?? 0.35, dif = p.ksDiffuse ?? 0.3
  const k = car ? Math.min(1.15, Math.pow((amb + dif) / 0.72, 1.3)) : Math.max(0.16, Math.min(layered ? 14 : 1.9, Math.pow((amb + dif) / 0.62, amb + dif > 0.62 && layered ? 2.2 : 1.5)))
  // A tight, strong highlight reads as a smooth surface; no highlight at all as a rough one.
  const shine = Math.min(1, (p.ksSpecular ?? 0) * 2.2), rough = 1 - shine * (1 - Math.pow(2 / ((p.ksSpecularEXP ?? 10) + 2), 0.25))
  const mat = keep(new (car ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial)({
    name: m.name, map, normalMap: normal, color: new THREE.Color(k, k, k), side: leaf || /Flags/.test(sh) ? THREE.DoubleSide : THREE.FrontSide,
    roughness: leaf ? 1 : mirror ? Math.min(rough, 0.28) : layered ? Math.max(0.72, rough) : Math.max(car ? 0.22 : 0.4, rough), metalness: mirror && !car ? 0.25 : 0,
    transparent: blend, depthWrite: !blend || (car && !/glass/i.test(m.name)), ...(blend ? { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 } : {}),
  }))
  if ((map?.userData.key && !leaf && !layered) || /marshal.?flag/i.test(m.name)) { mat.map = null; mat.color.set('#0b0d10'); mat.roughness = 0.35; mat.normalMap = null; return mat }
  const cut = !blend && (m.test === 1 || m.blend === 2 || leaf)
  if (cut) { mat.alphaTest = Math.max(0.2, Math.min(0.6, p.ksAlphaRef || 0.5)); mat.alphaToCoverage = true }
  if (m.depth === 2) mat.depthTest = false
  if (p.glow) { mat.emissive.setRGB(...(p.glow.map((v) => Math.min(1, Math.max(0, v))) as [number, number, number])); mat.emissiveMap = map; mat.emissiveIntensity = 0.55 }
  if (normal) mat.normalScale.setScalar(p.useDetail && !normal ? 0 : 1)
  const layers = layered ? (['R', 'G', 'B', 'A'] as const).map((c) => pic(m.tex['Detail' + c], true)) : [], mask = layered ? pic(m.tex.Mask, false) : null
  const detail = multi && p.useDetail && (p.detailUVMultiplier ?? 0) > 0 ? pic(m.tex.Detail, true) : null, bumps = detail && /NMDetail/.test(sh) ? pic(m.tex.NormalDetail, false) : null
  const du = /UVMult/.test(sh) ? p.diffuseMult || 1 : 1, nu = /UVMult/.test(sh) ? p.normalMult || 1 : p.normalUVMultiplier || 1
  const flat = !!normal?.userData.two, small = !!map && Math.max(map.image.width, map.image.height) <= 8
  const code = [layered, !!mask, layers.map((l) => (l ? 1 : 0)).join(''), !!maps, !!detail, !!bumps, cut, leaf, flat, small, blend].join()
  const uni: Record<string, { value: unknown }> = { mk: { value: mask }, l0: { value: layers[0] }, l1: { value: layers[1] }, l2: { value: layers[2] }, l3: { value: layers[3] }, mapsT: { value: maps }, dt: { value: detail }, dn: { value: bumps },
    // Numbers go in as inputs, so hundreds of materials share a handful of compiled programs.
    mu: { value: new THREE.Vector4(p.multR ?? 0, p.multG ?? 0, p.multB ?? 0, p.multA ?? 0) }, q: { value: new THREE.Vector4(Math.pow(p.magicMult ?? 1, 2.2), p.detailUVMultiplier ?? 1, p.detailNormalBlend ?? 0.5, /Alpha$/.test(sh) ? Math.min(1, p.alpha ?? 1) : 1) }, uvk: { value: new THREE.Vector2(du, nu) } }
  mat.userData.pics = [mask, ...layers, maps, detail, bumps].filter(Boolean)
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uni)
    s.vertexShader = 'varying vec3 vP;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvP = position;')
    let f = s.fragmentShader
    const paint = [`vec4 dc = texture2D(map, vMapUv * uvk.x);`]
    if (cut && !small) paint.push('{ vec2 px = vMapUv * vec2(textureSize(map, 0)); float mip = max(0., .5 * log2(max(dot(dFdx(px), dFdx(px)), dot(dFdy(px), dFdy(px))))); dc.a *= 1. + mip * .22; }') // keep leaves and wire from thinning out far away
    if (layered && mask) {
      const parts = layers.map((l, i) => (l ? `mw.${'rgba'[i]} * texture2D(l${i}, vP.xz * mu.${'xyzw'[i]}).rgb` : '')).filter(Boolean)
      if (parts.length) paint.push(`vec4 mw = texture2D(mk, vMapUv); vec3 mix4 = ${parts.join(' + ')};`, 'dc.rgb *= mix4 * q.x;')
    }
    if (detail) paint.push(`vec4 dv = texture2D(dt, vMapUv * q.y); dc.rgb *= mix(dv.rgb, vec3(1.), dc.a);`)
    paint.push(blend || cut ? 'diffuseColor *= dc;' : 'diffuseColor.rgb *= dc.rgb;')
    if (blend) paint.push('diffuseColor.a *= q.w;')
    f = f.replace('#include <map_fragment>', map ? paint.join('\n') : '')
    if (maps) f = f.replace('#include <roughnessmap_fragment>', 'vec3 mq = texture2D(mapsT, vMapUv).rgb; float roughnessFactor = mix(1., roughness, clamp(mq.r * mix(.5, 1., mq.g) * 1.15, 0., 1.));')
    if (normal) f = f.replace('#include <normal_fragment_maps>', `vec3 mapN = texture2D(normalMap, vNormalMapUv * uvk.y).xyz * 2. - 1.;
      ${flat ? 'mapN.z = sqrt(max(0., 1. - dot(mapN.xy, mapN.xy)));' : ''} ${bumps ? `mapN.xy += (texture2D(dn, vNormalMapUv * q.y).xy * 2. - 1.) * q.z;` : ''}
      mapN.xy *= normalScale; normal = normalize(tbn * mapN);`)
    if (leaf) f = f.replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize(normalize(vNormal) + (viewMatrix * vec4(0., 1.1, 0., 0.)).xyz); vec3 nonPerturbedNormal = normal;')
    s.fragmentShader = 'varying vec3 vP; uniform sampler2D mk, l0, l1, l2, l3, mapsT, dt, dn; uniform vec4 mu, q; uniform vec2 uvk;\n' + f
  }
  mat.customProgramCacheKey = () => code
  return mat
}

/** One stored shape: positions, picture coordinates, normals, then triangles. */
export function shape(data: ArrayBuffer, nv: number, ni: number, at: number, keepIn = true) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(data, at, nv * 3), 3))
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(data, at + nv * 12, nv * 2), 2))
  g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(data, at + nv * 20, nv * 4), 4, true))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(data, at + nv * 24, ni), 1))
  if (keepIn) g.computeBoundingSphere()
  return g
}
