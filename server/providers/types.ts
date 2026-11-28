import type { LatLng } from '../../shared/types.js';

/**
 * FEAT-008 provider contract (R1). Every live source implements `Provider` and
 * returns link observations, incidents or weather, each with a source id and a
 * timestamp. Types marked "client-visible" must later move to `shared/types.ts`
 * (`LinkLiveFactor`, `ProviderStatus`, `ProviderStatusKind`, `SuggestedIncident`).
 */

export type ProviderId = 'google' | 'tomtom' | 'here' | 'dgt' | 'weather';

export const PROVIDER_IDS: readonly ProviderId[] = ['google', 'tomtom', 'here', 'dgt', 'weather'];

/** Link geometry handed to providers: snapped geometry when known, schematic otherwise. */
export interface LinkGeometry {
  linkId: string;
  /** Ordered in the direction of travel (from → to). */
  path: LatLng[];
  /** Original hand-drawn path; Google uses it to keep its vias stable. */
  schematicPath?: LatLng[];
}

/** One provider's speed ratio for one link at one time. */
export interface LinkObservation {
  linkId: string;
  source: string;
  /** live speed / free-flow speed (or free-flow time / live time), clamped to 0–1.5. */
  speedRatio: number;
  /** Epoch ms: provider timestamp when present, else receive time. */
  observedAt: number;
  /** Provider's own confidence in [0, 1], when it gives one. */
  providerConfidence?: number;
}

export interface ProviderIncident {
  source: string;
  externalId: string;
  linkId: string;
  type: 'closure' | 'capacity';
  /** Remaining capacity share: 0 = closed, 1 = no effect. */
  capacityFactor: number;
  description: string;
  observedAt: number;
  until?: number;
}

export interface WeatherReading {
  source: string;
  precipitationMmH: number;
  observedAt: number;
}

export interface PollResult {
  observations?: LinkObservation[];
  incidents?: ProviderIncident[];
  weather?: WeatherReading;
  /** Items dropped because they matched no link within 30 m (R4 debug stats). */
  unmatched?: number;
}

export interface ProviderLimits {
  perMinute: number;
  perDay: number;
}

export interface Provider {
  id: ProviderId;
  ttlMs: number;
  limits: ProviderLimits;
  /** Seconds between polls when healthy. */
  pollSec: number;
  /** HTTP requests one poll will spend (counted against the limits). Default 1. */
  requestCost?(links: LinkGeometry[]): number;
  poll(links: LinkGeometry[], signal: AbortSignal): Promise<PollResult>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type ProviderErrorKind = 'auth' | 'quota' | 'http' | 'malformed' | 'timeout';

/** Error thrown by adapters. Its message never contains a URL or a key. */
export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly httpStatus?: number,
    readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Fused per-link result handed to the engine. Client-visible → shared/types.ts. */
export interface LinkLiveFactor {
  linkId: string;
  speedRatio: number;
  confidence: number;
  disputed: boolean;
  sources: string[];
  source: 'fused' | 'simulation';
}

/** Client-visible → shared/types.ts. */
export type ProviderStatusKind = 'ok' | 'degraded' | 'down' | 'quota-exhausted' | 'disabled';

/** Client-visible → shared/types.ts. Never carries a key (R13). */
export interface ProviderStatus {
  id: ProviderId;
  status: ProviderStatusKind;
  lastSuccessIso?: string;
  requestsToday: number;
  dailyLimit: number;
  lastError?: string;
}
