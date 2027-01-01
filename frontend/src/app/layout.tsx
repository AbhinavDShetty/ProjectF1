import type { Metadata, Viewport } from 'next'
import { ReactNode } from 'react'
import '@fontsource-variable/archivo/index.css'
import '@fontsource-variable/league-gothic/index.css'
import { SITE } from '../lib/site'
import Shell from '../ui/Shell'
import './globals.css'

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  openGraph: { siteName: 'Apex', type: 'website', images: [{ url: '/world/chase.webp', width: 2000, height: 1188 }] },
  twitter: { card: 'summary_large_image' },
  title: { default: 'Apex: F1 predictions and live timing', template: '%s | Apex' },
  description: 'Formula 1 race predictions from recent form, live timing, every track in 3D and every driver since 1950.',
}
export const viewport: Viewport = { themeColor: '#0f1010', colorScheme: 'dark' }

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><Shell>{children}</Shell></body></html>
}
