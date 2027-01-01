import type { MetadataRoute } from 'next'
import { GROUPS } from '../lib/pages'
import { SITE } from '../lib/site'
import laps from '../../public/laps/index.json'

/** Every main page and every circuit with a 3D model. */
export default function sitemap(): MetadataRoute.Sitemap {
  return ['/', ...GROUPS.flatMap(([, p]) => p.map(([href]) => href)), ...(laps as { id: string }[]).map((l) => '/tracks/' + l.id), '/privacy', '/terms', '/credits'].map((p) => ({ url: SITE + p }))
}
