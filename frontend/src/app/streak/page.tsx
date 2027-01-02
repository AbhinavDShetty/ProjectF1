import type { Metadata } from 'next'
import StreakPage from '../../views/Streak'

export const metadata: Metadata = { title: 'Your streak' }
export default function Page() { return <StreakPage /> }
