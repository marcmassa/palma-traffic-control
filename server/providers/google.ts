import type { LatLng } from '../../shared/types.js';
import { type GoogleSegmentLive, type GoogleSyncResult, fetchLiveNetwork } from './googleRoutes.js';
import { clampRatio } from './http.js';
import {
  type LinkGeometry,
  type LinkObservation,
  type PollResult,
  type Provider,
  ProviderError,
  type ProviderLimits,
} from './types.js';

/**
 * Google Routes as a FEAT-008 provider (R1, R4). Wraps `server/googleRoutes.ts`
 * (FEAT-001), which still owns the HTTP details and geometry snapping.
 *
 * Map-matching (R4) is by construction: each request is routed through the
 * link's own schematic waypoints, so the answer belongs to that link. Responses
 * without a usable route are dropped. The latest raw results stay available
 * through `latestLive()` so the server can keep snapping geometry.
 */

export type LiveNetworkFetcher = (
  apiKey: string,
  segments: Array<{ id: string }>,
  schematicPaths: Map<string, LatLng[]>,
  timeoutMs?: number
) => Promise<GoogleSyncResult>;

export interface GoogleProviderOptions {
  apiKey: string;
  limits: ProviderLimits;
  pollSec: number;
  /** Poll once at start, then only on manual sync. */
  pollOnce?: boolean;
  ttlMs: number;
  /** Injection point for tests; defaults to `fetchLiveNetwork`. */
  fetchNetwork?: LiveNetworkFetcher;
  now?: () => number;
}

const AUTH_HINT = /API key|API_KEY|PERMISSION_DENIED|401|403/i;
const QUOTA_HINT = /RESOURCE_EXHAUSTED|429|quota/i;

export function googleObservations(live: Record<string, GoogleSegmentLive>, observedAt: number): LinkObservation[] {
  const out: LinkObservation[] = [];
  for (const [linkId, seg] of Object.entries(live)) {
    if (!(seg.delayFactor > 0) || !Number.isFinite(seg.delayFactor) || seg.path.length < 2) continue;
    out.push({ linkId, source: 'google', speedRatio: clampRatio(1 / seg.delayFactor), observedAt });
  }
  return out;
}

export class GoogleProvider implements Provider {
  readonly id = 'google' as const;
  readonly ttlMs: number;
  readonly limits: ProviderLimits;
  readonly pollSec: number;
  readonly pollOnce: boolean;
  private readonly apiKey: string;
  private readonly fetchNetwork: LiveNetworkFetcher;
  private readonly now: () => number;
  private live: Record<string, GoogleSegmentLive> = {};

  constructor(opts: GoogleProviderOptions) {
    this.apiKey = opts.apiKey;
    this.limits = opts.limits;
    this.pollSec = opts.pollSec;
    this.pollOnce = opts.pollOnce ?? false;
    this.ttlMs = opts.ttlMs;
    this.fetchNetwork = opts.fetchNetwork ?? fetchLiveNetwork;
    this.now = opts.now ?? Date.now;
  }

  /** One Routes request per link with a usable path. */
  requestCost(links: LinkGeometry[]): number {
    return links.filter((l) => (l.schematicPath ?? l.path).length >= 2).length;
  }

  latestLive(): Record<string, GoogleSegmentLive> {
    return this.live;
  }

  async poll(links: LinkGeometry[], signal: AbortSignal): Promise<PollResult> {
    const paths = new Map<string, LatLng[]>();
    for (const l of links) paths.set(l.linkId, l.schematicPath ?? l.path);
    const segments = links.map((l) => ({ id: l.linkId }));

    const aborted = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new ProviderError('timeout', 'tiempo de espera agotado'));
      signal.addEventListener('abort', () => reject(new ProviderError('timeout', 'tiempo de espera agotado')), {
        once: true,
      });
    });
    const result = await Promise.race([this.fetchNetwork(this.apiKey, segments, paths), aborted]);

    const observations = googleObservations(result.live, this.now());
    if (observations.length === 0 && segments.length > 0) {
      const joined = result.errors.join(' ');
      if (AUTH_HINT.test(joined)) throw new ProviderError('auth', 'credenciales rechazadas');
      if (QUOTA_HINT.test(joined)) throw new ProviderError('quota', 'cuota del proveedor agotada');
      if (result.errors.length > 0) throw new ProviderError('http', 'ninguna ruta disponible');
      throw new ProviderError('malformed', 'respuesta sin rutas');
    }
    this.live = { ...this.live, ...result.live };
    return { observations, unmatched: segments.length - observations.length };
  }
}
