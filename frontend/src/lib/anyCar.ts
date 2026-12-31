import { buildCar, F1Car } from './car'
import type { RealLap } from './lap'

/** The full car model in this circuit's livery. If it cannot load, our simpler drawn car in the team's colour. */
export async function anyCar(id: string, real: RealLap | null): Promise<F1Car> {
  try { const m = await import('./modCar'); return await m.buildModCar(/antonelli/i.test(real?.name ?? '') ? 'antonelli' : 'russell', m.liveryAt(id), real?.tyre ?? 'SOFT') } catch (e) { console.error(e) }
  return buildCar(real?.team ?? '', real?.color ?? '#ff3120', real?.tyre ?? 'SOFT', real?.number ?? 26)
}
