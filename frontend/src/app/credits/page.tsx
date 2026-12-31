import type { Metadata } from 'next'
import { Credits } from '../../views/More'

export const metadata: Metadata = { title: 'Photo credits' }
export default function Page() { return <Credits /> }
