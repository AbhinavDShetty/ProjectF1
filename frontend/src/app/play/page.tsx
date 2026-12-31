import type { Metadata } from 'next'
import { Play } from '../../views/Play'

export const metadata: Metadata = { title: 'Play against the model' }
export default function Page() { return <Play /> }
