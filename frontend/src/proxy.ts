import { NextRequest, NextResponse } from 'next/server'

/**
 * Vouches for visitors on their way to the API: their real address, for rate limits, and the key that proves the request came through this site.
 * Anything of that name a visitor sent along is thrown away.
 */
export function proxy(req: NextRequest) {
  const headers = new Headers(req.headers)
  headers.delete('x-apex-key'); headers.delete('x-apex-ip')
  if (process.env.SITE_KEY) {
    headers.set('x-apex-key', process.env.SITE_KEY)
    headers.set('x-apex-ip', (req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim())
  }
  return NextResponse.next({ request: { headers } })
}

export const config = { matcher: ['/api/auth/:path*', '/api/account/:path*', '/api/account', '/api/me', '/api/daily/:path*', '/api/daily', '/api/game/:path*', '/api/game'] }
