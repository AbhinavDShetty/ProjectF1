import Link from 'next/link'

export default function NotFound() {
  return <div className="pagehead"><h1>Off track</h1><p className="lede">There is no page at this address.</p><Link className="slant" href="/">Back to the start</Link></div>
}
