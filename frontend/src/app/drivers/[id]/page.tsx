import type { Metadata } from 'next'
import { DriverPage } from '../../../views/Drivers'

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params
  return { title: decodeURIComponent(id).split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') }
}
export default function Page() { return <DriverPage /> }
