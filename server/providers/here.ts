import type { LatLng } from '../../shared/types.js';
import { clampRatio, defaultFetch, fetchJson, linksBbox } from './http.js';
import { matchPolyline } from './mapMatch.js';
import {
  type FetchLike,
  type LinkGeometry,
  type LinkObservation,
  type PollResult,
  type Provider,
  ProviderError,
  type ProviderLimits,
} from './types.js';

/**
 * HERE Traffic API v7 flow with shape location referencing (R1, R4).
 * Docs: https://www.here.com/docs/bundle/traffic-api-v7-api-reference/page/index.html
 * One bbox request per poll. Speeds are m/s; shapes are ordered in the direction
 * of travel, so the line's own heading is used when matching.
 */

const FLOW_URL = 'https://data.traffic.hereapi.com/v7/flow';

export interface HereFlowResponse {
  sourceUpdated?: string;
  results?: Array<{
    location?: { description?: string; shape?: { links?: Array<{ points?: Array<{ lat?: number; lng?: number }> }> } };
    currentFlow?: {
      speed?: number;
      speedUncapped?: number;
      freeFlow?: number;
      jamFactor?: number;
      confidence?: number;
      traversability?: string;
    };
  }>;
}

export function parseHereFlow(
  data: HereFlowResponse,
  links: LinkGeometry[],
  receivedAt: number
): { observations: LinkObservation[]; unmatched: number } {
  if (!data || !Array.isArray(data.results)) throw new ProviderError('malformed', 'results ausente');
  const updated = data.sourceUpdated ? Date.parse(data.sourceUpdated) : Number.NaN;
  const observedAt = Number.isFinite(updated) ? updated : receivedAt;

  // Several HERE segments can fall on one link: keep the one with most shape points.
  const best = new Map<string, { obs: LinkObservation; weight: number }>();
  let unmatched = 0;
  for (const r of data.results) {
    const flow = r.currentFlow;
    const shape: LatLng[] = (r.location?.shape?.links ?? [])
      .flatMap((l) => l.points ?? [])
      .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
      .map((p) => ({ lat: p.lat as number, lng: p.lng as number }));
    if (!flow || shape.length === 0) continue;

    let ratio: number;
    if (flow.traversability === 'closed') ratio = 0;
    else if ((flow.freeFlow ?? 0) > 0 && Number.isFinite(flow.speed)) ratio = (flow.speed as number) / (flow.freeFlow as number);
    else continue;

    const linkId = matchPolyline(shape, links, { useLineHeading: true });
    if (!linkId) {
      unmatched++;
      continue;
    }
    const obs: LinkObservation = {
      linkId,
      source: 'here',
      speedRatio: clampRatio(ratio),
      observedAt,
      ...(typeof flow.confidence === 'number' ? { providerConfidence: Math.max(0, Math.min(1, flow.confidence)) } : {}),
    };
    const prev = best.get(linkId);
    if (!prev || shape.length > prev.weight) best.set(linkId, { obs, weight: shape.length });
  }
  return { observations: [...best.values()].map((b) => b.obs), unmatched };
}

export interface HereProviderOptions {
  apiKey: string;
  limits: ProviderLimits;
  pollSec: number;
  ttlMs: number;
  fetch?: FetchLike;
  now?: () => number;
}

export class HereProvider implements Provider {
  readonly id = 'here' as const;
  readonly ttlMs: number;
  readonly limits: ProviderLimits;
  readonly pollSec: number;
  private readonly apiKey: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(opts: HereProviderOptions) {
    this.apiKey = opts.apiKey;
    this.limits = opts.limits;
    this.pollSec = opts.pollSec;
    this.ttlMs = opts.ttlMs;
    this.fetchFn = opts.fetch ?? defaultFetch();
    this.now = opts.now ?? Date.now;
  }

  async poll(links: LinkGeometry[], signal: AbortSignal): Promise<PollResult> {
    const bbox = linksBbox(links);
    if (!bbox) return { observations: [] };
    const url =
      `${FLOW_URL}?locationReferencing=shape&in=bbox:${bbox.map((v) => v.toFixed(5)).join(',')}` +
      `&apiKey=${encodeURIComponent(this.apiKey)}`;
    const data = await fetchJson<HereFlowResponse>(this.fetchFn, url, { signal });
    return parseHereFlow(data, links, this.now());
  }
}
