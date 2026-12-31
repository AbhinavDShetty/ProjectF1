import type { Metadata } from 'next'
import { News } from '../../views/More'

export const metadata: Metadata = { title: 'News' }
export default function Page() { return <News /> }
