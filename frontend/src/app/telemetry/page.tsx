import type { Metadata } from 'next'
import Telemetry from '../../views/Telemetry'

export const metadata: Metadata = { title: 'Telemetry' }
export default function Page() { return <Telemetry /> }
