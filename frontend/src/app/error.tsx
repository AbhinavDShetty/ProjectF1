'use client'
/** Shown if a page breaks, so a visitor is never left with a blank screen. */
export default function Broken({ reset }: { reset: () => void }) {
  return <div className="pagehead"><h1>Spun off</h1><p className="lede">Something on this page broke. It is our fault, not yours.</p><button className="slant" onClick={reset}>Try again</button></div>
}
