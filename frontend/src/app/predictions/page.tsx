import type { Metadata } from 'next'
import { default as Predict } from '../../views/Predict'

export const metadata: Metadata = { title: 'Prediction' }
export default function Page() { return <Predict /> }
