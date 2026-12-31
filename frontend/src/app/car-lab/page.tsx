import type { Metadata } from 'next'
import CarLab from '../../views/CarLab'

export const metadata: Metadata = { title: 'Car lab' }
export default function Page() { return <CarLab /> }
