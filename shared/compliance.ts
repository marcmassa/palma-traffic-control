/**
 * FEAT-010 shared compliance constants: provider attributions (R13), the
 * simulation disclosure (R3), consent policy version (R11) and the rule that
 * keeps Google Maps Platform content off non-Google maps (R12).
 *
 * Legal texts use placeholders for the data controller until FEAT-010 Q1 is answered.
 */
import type { CorridorSegment, LatLng } from './types.js';

/** Data providers whose content can reach a page. */
export type AttributedProviderId = 'google' | 'tomtom' | 'here' | 'dgt' | 'open-meteo' | 'aemet' | 'aisstream';

export interface ProviderAttribution {
  id: AttributedProviderId;
  /** Text shown next to the data (R13). */
  attribution: string;
  licence: string;
  url: string;
}

export const PROVIDER_ATTRIBUTIONS: Record<AttributedProviderId, ProviderAttribution> = {
  google: {
    id: 'google',
    attribution: 'Datos de tráfico y mapa: © Google',
    licence: 'Google Maps Platform Terms of Service',
    url: 'https://cloud.google.com/maps-platform/terms',
  },
  tomtom: {
    id: 'tomtom',
    attribution: 'Datos de tráfico: © TomTom',
    licence: 'TomTom Developer Terms',
    url: 'https://developer.tomtom.com/terms-and-conditions',
  },
  here: {
    id: 'here',
    attribution: 'Datos de tráfico: © HERE',
    licence: 'HERE Terms of Service',
    url: 'https://legal.here.com/terms',
  },
  dgt: {
    id: 'dgt',
    attribution: 'Incidencias: Dirección General de Tráfico (NAP)',
    licence: 'Licencia de datos abiertos del Punto de Acceso Nacional (DGT)',
    url: 'https://nap.dgt.es',
  },
  'open-meteo': {
    id: 'open-meteo',
    attribution: 'Datos meteorológicos: Open-Meteo.com',
    licence: 'CC BY 4.0',
    url: 'https://open-meteo.com',
  },
  aemet: {
    id: 'aemet',
    attribution: 'Datos meteorológicos: © AEMET',
    licence: 'Condiciones de reutilización de AEMET OpenData',
    url: 'https://opendata.aemet.es',
  },
  // FEAT-009 R19: AIS vessel positions and beacons.
  aisstream: {
    id: 'aisstream',
    attribution: 'Datos AIS: aisstream.io',
    licence: 'aisstream.io Terms of Service',
    url: 'https://aisstream.io',
  },
};

/** Provider ids as they appear in the state (`ProviderStatus.id`, weather `source`, `liveSources`). */
export function attributionFor(id: string): ProviderAttribution | undefined {
  if (id === 'weather') return undefined;
  return (PROVIDER_ATTRIBUTIONS as Record<string, ProviderAttribution>)[id];
}

/** Attributions for every provider whose data is on screen, deduplicated, in a stable order. */
export function activeAttributions(ids: Iterable<string>): ProviderAttribution[] {
  const wanted = new Set<string>(ids);
  return (Object.keys(PROVIDER_ATTRIBUTIONS) as AttributedProviderId[])
    .filter((id) => wanted.has(id))
    .map((id) => PROVIDER_ATTRIBUTIONS[id]);
}

/** R3: visible on every operator and citizen page while no authorised connector exists (R2). */
export const SIMULATION_DISCLOSURE =
  'Simulación: los tiempos semafóricos, mensajes de paneles y desvíos mostrados son recomendaciones simuladas; no se actúa sobre equipos reales.';

/** R12 (decision 2026-11-29 b): the citizen page's network figures are model estimates. */
export const CITIZEN_KPI_DISCLOSURE =
  'Las cifras generales de la red son estimaciones del modelo de simulación, sin datos de tráfico en directo de Google ni de otros proveedores.';

/** R11: bump when the consent categories or the privacy notice change. */
export const CONSENT_POLICY_VERSION = '2026-11-28';

/** Static legal pages (R7, R15), served from `client/public/legal/`. */
export const LEGAL_PAGES = {
  privacy: '/legal/privacidad.html',
  accessibility: '/legal/accesibilidad.html',
  legalNotice: '/legal/avisolegal.html',
} as const;

/* ---------- R12: Google content only on Google maps ---------- */

type SegmentLike = Pick<CorridorSegment, 'id' | 'path'> &
  Partial<
    Pick<
      CorridorSegment,
      | 'snappedToRoad'
      | 'liveSpans'
      | 'liveSources'
      | 'liveSource'
      | 'googleDelayFactor'
      | 'liveDurationSec'
      | 'staticDurationSec'
      | 'liveDistanceMeters'
      | 'travelTimeSec'
      | 'currentLoadPct'
    >
  >;

/**
 * True when the link's live value includes Google Maps Platform observations:
 * fused with Google among its sources, or set by a direct Routes sync (snapped,
 * delay factor, not yet re-fused).
 */
export function hasGoogleTraffic(seg: SegmentLike): boolean {
  if (seg.liveSources?.includes('google')) return true;
  if (seg.liveSource === 'fused') return false;
  return Boolean(seg.snappedToRoad) && seg.googleDelayFactor !== undefined;
}

/** Segment as a non-Google map may draw it: schematic geometry, no Google spans or times. */
export type NonGoogleSegment<T extends SegmentLike> = Omit<
  T,
  'liveSpans' | 'liveDurationSec' | 'staticDurationSec' | 'liveDistanceMeters'
> & {
  /** True when the live value includes Google data: draw it neutral, without load or time. */
  googleRestricted: boolean;
};

/**
 * R12: strips Google-snapped geometry (replaced by the schematic path, or dropped
 * when none is known) and Google live spans/durations. Links whose live value
 * includes Google are flagged so the map shows them without load or time.
 */
export function toNonGoogleSegment<T extends SegmentLike>(
  seg: T,
  schematicPath: LatLng[] | undefined
): NonGoogleSegment<T> {
  const {
    liveSpans: _spans,
    liveDurationSec: _live,
    staticDurationSec: _static,
    liveDistanceMeters: _dist,
    ...rest
  } = seg;
  const path = seg.snappedToRoad ? (schematicPath ?? []) : seg.path;
  return { ...rest, path, snappedToRoad: false, googleRestricted: hasGoogleTraffic(seg) } as NonGoogleSegment<T>;
}

/** Maximum age of cached Google content (Google Maps Platform terms: 30 days for cacheable fields). */
export const GOOGLE_CONTENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
