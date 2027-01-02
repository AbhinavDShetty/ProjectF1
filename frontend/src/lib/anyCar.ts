import { buildCar, F1Car } from './car'
import type { RealLap } from './lap'

/** Mercedes' two 2026 cars come with their own detailed skins, one for each circuit. */
export const ownSkin = (w: Pick<RealLap, 'year' | 'code'>) => w.year >= 2026 && /^(RUS|ANT)$/.test(w.code)

/** The full car model in the paint of the driver whose lap it is. If it cannot load, our simpler drawn car in the team's colour. */
export async function anyCar(id: string, real: RealLap | null): Promise<F1Car> {
  try {
    const [m, l] = await Promise.all([import('./modCar'), import('./livery')]), [car, coat] = await Promise.all([m.buildModCar(real?.code === 'ANT' ? 'antonelli' : 'russell', m.liveryAt(id), real?.tyre ?? 'SOFT'), real && !ownSkin(real) ? l.liveryOf(real) : null])
    if (coat) car.wear?.(coat)
    return car
  } catch (e) { console.error(e) }
  return buildCar(real?.team ?? '', real?.color ?? '#ff3120', real?.tyre ?? 'SOFT', real?.number ?? 26)
}
