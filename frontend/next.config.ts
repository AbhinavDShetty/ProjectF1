import type { NextConfig } from 'next'

// Where the Python API runs. On Vercel set BACKEND_URL to the Render address.
const backend = (process.env.BACKEND_URL || 'http://127.0.0.1:8000').replace(/\/$/, '')
const dev = process.env.NODE_ENV === 'development'

// What a page may load, and from where. Everything runs from this site; only pictures come from elsewhere.
const policy = [
  "default-src 'self'", `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${dev ? " 'unsafe-eval'" : ''}`, "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:", "font-src 'self' data:", `connect-src 'self' blob: data:${dev ? ' ws:' : ''}`, "worker-src 'self' blob:",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-src 'none'", "frame-ancestors 'none'",
].join('; ')

const config: NextConfig = {
  poweredByHeader: false,
  rewrites: async () => [{ source: '/api/:path*', destination: `${backend}/api/:path*` }],
  headers: async () => [
    { source: '/:path*', headers: [
      { key: 'Content-Security-Policy', value: policy },
      { key: 'X-Frame-Options', value: 'DENY' }, // no other site can lay this one under a fake page
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()' },
      ...(process.env.VERCEL ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' }] : []),
    ] },
    ...['scenes', 'laps', 'survey', 'world', 'car'].map((d) => ({ source: `/${d}/:path*`, headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }] })),
  ],
}
export default config
