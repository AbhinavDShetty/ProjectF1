import type { Metadata } from 'next'
import { WhatIf } from '../../views/WhatIf'

export const metadata: Metadata = { title: 'What if' }
export default function Page() { return <WhatIf /> }
