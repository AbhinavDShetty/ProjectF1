import type { Metadata } from 'next'
import { Calendar } from '../../views/Tracks'

export const metadata: Metadata = { title: 'Calendar' }
export default function Page() { return <Calendar /> }
