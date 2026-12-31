'use client'
import { createContext, ReactNode, useContext, useEffect, useState } from 'react'

const Ctx = createContext<{ pro: boolean; setPro: (v: boolean) => void }>({ pro: false, setPro: () => {} })
export const usePro = () => useContext(Ctx)
export const PRO_PAGES = [['/telemetry', 'Telemetry'], ['/strategy', 'Race pace'], ['/car-lab', 'Car lab'], ['/tech', 'Tech']]

/** Hardcore mode: remembered on this device, and switched on by opening one of its pages. */
export function ProProvider({ path, children }: { path: string; children: ReactNode }) {
  const [pro, set] = useState(false)
  const setPro = (v: boolean) => { set(v); try { localStorage.setItem('apex-pro', v ? '1' : '0') } catch {} }
  useEffect(() => { try { if (localStorage.getItem('apex-pro') === '1') set(true) } catch {} }, [])
  useEffect(() => { if (PRO_PAGES.some(([h]) => path.startsWith(h))) setPro(true) }, [path])
  useEffect(() => { document.documentElement.toggleAttribute('data-pro', pro) }, [pro])
  return <Ctx.Provider value={{ pro, setPro }}>{children}</Ctx.Provider>
}

export function ProSwitch({ onChange }: { onChange?: (v: boolean) => void }) {
  const { pro, setPro } = usePro()
  return <button type="button" className="proswitch" role="switch" aria-checked={pro} onClick={() => { setPro(!pro); onChange?.(!pro) }}><i aria-hidden />Hardcore</button>
}
