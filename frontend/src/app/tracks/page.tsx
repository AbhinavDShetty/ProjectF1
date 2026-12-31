import type { Metadata } from 'next'
import { Tracks } from '../../views/Tracks'

export const metadata: Metadata = { title: 'Tracks' }
export default function Page() { return <Tracks /> }
