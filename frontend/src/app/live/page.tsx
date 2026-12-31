import type { Metadata } from 'next'
import { default as Live } from '../../views/Live'

export const metadata: Metadata = { title: 'Live timing' }
export default function Page() { return <Live /> }
