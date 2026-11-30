import type { SimulationState } from '../../../shared/types';

/**
 * FEAT-010 R13: providers whose data the operator page shows: healthy providers,
 * sources fused on any link, the weather source, Google after a live sync or while
 * the Google basemap is on screen.
 */
export function operatorAttributionIds(
  state: Pick<SimulationState, 'providers' | 'segments' | 'weather' | 'googleLiveSegments' | 'maritime'>,
  googleMapShown: boolean
): string[] {
  const ids = new Set<string>();
  // FEAT-009 R19: AIS vessels and beacons on the maps.
  if (state.maritime?.source === 'ais' || (state.maritime?.vessels.length ?? 0) > 0) ids.add('aisstream');
  for (const p of state.providers ?? []) if (p.status === 'ok' && p.id !== 'weather') ids.add(p.id);
  for (const seg of state.segments) for (const src of seg.liveSources ?? []) ids.add(src);
  if (state.weather?.source) ids.add(state.weather.source);
  if (state.googleLiveSegments > 0 || googleMapShown) ids.add('google');
  return [...ids];
}
