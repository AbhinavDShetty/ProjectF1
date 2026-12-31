import type { NextConfig } from 'next'

// Where the Python API runs. On Vercel set BACKEND_URL to the Render address.
const backend = (process.env.BACKEND_URL || 'http://127.0.0.1:8000').replace(/\/$/, '')

const config: NextConfig = {
  rewrites: async () => [{ source: '/api/:path*', destination: `${backend}/api/:path*` }],
  headers: async () => [
    ...['scenes', 'laps', 'survey', 'world', 'car'].map((d) => ({ source: `/${d}/:path*`, headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }] })),
  ],
}
export default config
