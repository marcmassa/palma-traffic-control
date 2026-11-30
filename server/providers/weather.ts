import { defaultFetch, fetchJson } from './http.js';
import {
  type FetchLike,
  type LinkGeometry,
  type PollResult,
  type Provider,
  ProviderError,
  type ProviderLimits,
  type WeatherReading,
} from './types.js';

/**
 * Weather over Palma (R15, Q3): Open-Meteo by default (keyless), AEMET OpenData
 * when `WEATHER_PROVIDER=aemet` and `AEMET_API_KEY` are set.
 * Docs: https://open-meteo.com/en/docs (current=precipitation, 15-minute sums)
 *       https://opendata.aemet.es/dist/index.html (observacion/convencional, `prec` = mm last hour)
 */

export const PALMA = { lat: 39.5696, lng: 2.6502 };
/** Palma de Mallorca airport (Son Sant Joan). */
export const AEMET_STATION = 'B278';
/** WHILE precipitation ≥ this (mm/h), the engine applies the rain factor (R15). */
export const RAIN_THRESHOLD_MM_H = 1;
export const DEFAULT_RAIN_CAPACITY_FACTOR = 0.85;

/** Rain capacity factor for a reading: 0.85 (or the configured one) at ≥ 1 mm/h, else 1. */
export function rainCapacityFactor(
  reading: WeatherReading | undefined | null,
  factor = DEFAULT_RAIN_CAPACITY_FACTOR
): number {
  return reading && reading.precipitationMmH >= RAIN_THRESHOLD_MM_H ? factor : 1;
}

export interface OpenMeteoResponse {
  current?: { time?: string; interval?: number; precipitation?: number };
}

export function parseOpenMeteo(data: OpenMeteoResponse, receivedAt: number): WeatherReading {
  const c = data?.current;
  if (!c || typeof c.precipitation !== 'number' || !Number.isFinite(c.precipitation)) {
    throw new ProviderError('malformed', 'Open-Meteo sin precipitación');
  }
  const interval = c.interval && c.interval > 0 ? c.interval : 3600;
  // `timezone=GMT`: times come without offset and are UTC.
  const t = c.time ? Date.parse(`${c.time}Z`) : Number.NaN;
  return {
    source: 'open-meteo',
    precipitationMmH: (c.precipitation * 3600) / interval,
    observedAt: Number.isFinite(t) ? t : receivedAt,
  };
}

export interface AemetObservation {
  idema?: string;
  fint?: string;
  prec?: number;
}

export function parseAemetObservations(rows: AemetObservation[], receivedAt: number): WeatherReading {
  if (!Array.isArray(rows)) throw new ProviderError('malformed', 'AEMET sin observaciones');
  const valid = rows
    .filter((r) => typeof r.prec === 'number' && Number.isFinite(r.prec))
    .map((r) => ({ prec: r.prec as number, t: r.fint ? Date.parse(r.fint.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : Number.NaN }))
    .sort((a, b) => (Number.isFinite(a.t) ? a.t : 0) - (Number.isFinite(b.t) ? b.t : 0));
  const last = valid[valid.length - 1];
  if (!last) throw new ProviderError('malformed', 'AEMET sin precipitación');
  return { source: 'aemet', precipitationMmH: last.prec, observedAt: Number.isFinite(last.t) ? last.t : receivedAt };
}

export interface WeatherProviderOptions {
  kind: 'open-meteo' | 'aemet';
  aemetApiKey?: string;
  limits: ProviderLimits;
  pollSec: number;
  ttlMs: number;
  fetch?: FetchLike;
  now?: () => number;
}

export class WeatherProvider implements Provider {
  readonly id = 'weather' as const;
  readonly ttlMs: number;
  readonly limits: ProviderLimits;
  readonly pollSec: number;
  readonly kind: 'open-meteo' | 'aemet';
  private readonly aemetApiKey?: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(opts: WeatherProviderOptions) {
    this.kind = opts.kind;
    this.aemetApiKey = opts.aemetApiKey;
    this.limits = opts.limits;
    this.pollSec = opts.pollSec;
    this.ttlMs = opts.ttlMs;
    this.fetchFn = opts.fetch ?? defaultFetch();
    this.now = opts.now ?? Date.now;
  }

  /** AEMET answers with a link to the data: two requests per poll. */
  requestCost(): number {
    return this.kind === 'aemet' ? 2 : 1;
  }

  async poll(_links: LinkGeometry[], signal: AbortSignal): Promise<PollResult> {
    if (this.kind === 'open-meteo') {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${PALMA.lat}&longitude=${PALMA.lng}&current=precipitation&timezone=GMT`;
      return { weather: parseOpenMeteo(await fetchJson<OpenMeteoResponse>(this.fetchFn, url, { signal }), this.now()) };
    }
    const meta = await fetchJson<{ estado?: number; datos?: string }>(
      this.fetchFn,
      `https://opendata.aemet.es/opendata/api/observacion/convencional/datos/estacion/${AEMET_STATION}?api_key=${encodeURIComponent(this.aemetApiKey ?? '')}`,
      { signal, headers: { Accept: 'application/json' } }
    );
    if (meta.estado === 401) throw new ProviderError('auth', 'credenciales rechazadas', 401);
    if (meta.estado === 429) throw new ProviderError('quota', 'cuota del proveedor agotada', 429);
    if (!meta.datos || !meta.datos.startsWith('https://opendata.aemet.es/')) {
      throw new ProviderError('malformed', 'AEMET sin enlace de datos');
    }
    const rows = await fetchJson<AemetObservation[]>(this.fetchFn, meta.datos, { signal });
    return { weather: parseAemetObservations(rows, this.now()) };
  }
}
