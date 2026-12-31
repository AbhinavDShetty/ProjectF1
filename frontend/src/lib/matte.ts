import type * as THREE from 'three'

/**
 * Turn down how much of the sky and sun a surface mirrors. Every standard material reflects a little,
 * and at the low angle of a helicopter shot that makes tarmac, grass and concrete look wet.
 */
export function matte<T extends THREE.MeshStandardMaterial>(m: T, sheen: number): T {
  const was = m.onBeforeCompile, key = Object.hasOwn(m, 'customProgramCacheKey') ? m.customProgramCacheKey() : was.toString()
  m.onBeforeCompile = (s, r) => { was.call(m, s, r); s.uniforms.sheen0 = { value: sheen }; s.fragmentShader = dull(s.fragmentShader) }
  m.customProgramCacheKey = () => key + '|matte'
  return m
}

/** The shader half of `matte`, for materials that already build their own. Needs a `sheen0` uniform. */
export const dull = (f: string) => 'uniform float sheen0;\n' + f.replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.directSpecular *= sheen0; reflectedLight.indirectSpecular *= sheen0;')
