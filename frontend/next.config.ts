import { existsSync, readdirSync } from 'node:fs'
import type { NextConfig } from 'next'

// Where the Python API runs. On Vercel set BACKEND_URL to the Render address.
const backend = (process.env.BACKEND_URL || 'http://127.0.0.1:8000').replace(/\/$/, '')

// Full models kept on this computer only. The folder is not in git, so a published build finds none.
const has = (f: string) => existsSync(new URL(`./public/local/${f}`, import.meta.url))
const tracks = has('tracks') ? readdirSync(new URL('./public/local/tracks', import.meta.url)).filter((id) => has(`tracks/${id}/track.json`)) : []

const config: NextConfig = {
  env: { LOCAL_MODELS: [...tracks, ...(has('car/car.json') ? ['car'] : [])].join(',') },
  rewrites: async () => [{ source: '/api/:path*', destination: `${backend}/api/:path*` }],
  headers: async () => [
    { source: '/scenes/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }] },
  ],
}
export default config
