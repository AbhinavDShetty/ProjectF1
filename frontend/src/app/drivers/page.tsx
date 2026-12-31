import type { Metadata } from 'next'
import { Drivers } from '../../views/Drivers'

export const metadata: Metadata = { title: 'Drivers' }
export default function Page() { return <Drivers /> }
