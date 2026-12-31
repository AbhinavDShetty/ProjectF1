import type { Metadata } from 'next'
import { Suspense } from 'react'
import { Compare } from '../../views/More'

export const metadata: Metadata = { title: 'Compare drivers' }
export default function Page() { return <Suspense><Compare /></Suspense> }
