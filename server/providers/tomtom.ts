import type { LatLng } from '../../shared/types.js';
import { clampRatio, defaultFetch, fetchJson, linksBbox } from './http.js';
import { matchPolyline, matchTouchedLinks, midpoint } from './mapMatch.js';
import {
  type FetchLike,
  type LinkGeometry,
  type LinkObservation,
  type PollResult,
  type Provider,
  ProviderError,
  type ProviderIncident,
  type ProviderLimits,
} from './types.js';

/**
 * TomTom Traffic Flow (Flow Segment Data v4) + Incident Details v5 (R1, R4, R14).
 * Docs: https://developer.tomtom.com/traffic-api/documentation/traffic-flow/flow-segment-data
 *       https://developer.tomtom.com/traffic-api/documentation/traffic-incidents/incident-details
 * One flow request per link (queried at its midpoint) plus one incidents request.
 */

const FLOW_URL = 'https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json';
const INCIDENTS_URL = 'https://api.tomtom.com/traffic/services/5/incidentDetails';
const INCIDENT_FIELDS =
  '{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description,code,iconCategory},startTime,endTime,from,to,roadNumbers}}}';

export interface TomTomFlowResponse {
  flowSegmentData?: {
    currentSpeed?: number;
    freeFlowSpeed?: number;
    currentTravelTime?: number;
    freeFlowTravelTime?: number;
    confidence?: number;
    roadClosure?: boolean;
    coordinates?: { coordinate?: Array<{ latitude?: number; longitude?: number }> };
  };
}

export interface TomTomIncidentsResponse {
  incidents?: Array<{
    geometry?: { type?: string; coordinates?: unknown };
    properties?: {
      id?: string;
      iconCategory?: number;
      magnitudeOfDelay?: number;
      events?: Array<{ description?: string }>;
      endTime?: string | null;
      from?: string;
      to?: string;
    };
  }>;
}

/** Parses one Flow Segment Data answer into an observation on `link`, or null if it does not match. */
export function parseTomTomFlow(
  data: TomTomFlowResponse,
  link: LinkGeometry,
  observedAt: number
): LinkObservation | null {
  const f = data?.flowSegmentData;
  if (!f || typeof f !== 'object') throw new ProviderError('malformed', 'flowSegmentData ausente');
  const coords: LatLng[] = (f.coordinates?.coordinate ?? [])
    .filter((c) => Number.isFinite(c.latitude) && Number.isFinite(c.longitude))
    .map((c) => ({ lat: c.latitude as number, lng: c.longitude as number }));
  if (coords.length === 0) throw new ProviderError('malformed', 'flowSegmentData sin geometría');
  // The returned segment must follow the queried link (≤ 30 m), or it is discarded (R4).
  if (matchPolyline(coords, [link]) === null) return null;

  let ratio: number;
  if (f.roadClosure) ratio = 0;
  else if (Number.isFinite(f.currentSpeed) && (f.freeFlowSpeed ?? 0) > 0) ratio = (f.currentSpeed as number) / (f.freeFlowSpeed as number);
  else if ((f.currentTravelTime ?? 0) > 0 && (f.freeFlowTravelTime ?? 0) > 0)
    ratio = (f.freeFlowTravelTime as number) / (f.currentTravelTime as number);
  else throw new ProviderError('malformed', 'flowSegmentData sin velocidades');

  return {
    linkId: link.linkId,
    source: 'tomtom',
    speedRatio: clampRatio(ratio),
    observedAt,
    ...(typeof f.confidence === 'number' ? { providerConfidence: Math.max(0, Math.min(1, f.confidence)) } : {}),
  };
}

/** iconCategory: 1 accident, 7 lane closed, 8 road closed, 9 road works, 14 broken-down vehicle, 6 jam (flow, skipped). */
const SKIPPED_CATEGORIES = new Set([0, 6, 13]);
const MAGNITUDE_FACTOR: Record<number, number> = { 0: 0.85, 1: 0.85, 2: 0.65, 3: 0.4, 4: 0 };

function toLine(geometry: { type?: string; coordinates?: unknown } | undefined): LatLng[] {
  const c = geometry?.coordinates;
  const pair = (v: unknown): LatLng | null =>
    Array.isArray(v) && Number.isFinite(v[0]) && Number.isFinite(v[1]) ? { lat: v[1] as number, lng: v[0] as number } : null;
  if (geometry?.type === 'Point') {
    const p = pair(c);
    return p ? [p] : [];
  }
  if (geometry?.type === 'LineString' && Array.isArray(c)) {
    return c.map(pair).filter((p): p is LatLng => p !== null);
  }
  return [];
}

export function parseTomTomIncidents(
  data: TomTomIncidentsResponse,
  links: LinkGeometry[],
  observedAt: number
): { incidents: ProviderIncident[]; unmatched: number } {
  if (!data || !Array.isArray(data.incidents)) throw new ProviderError('malformed', 'incidents ausente');
  const incidents: ProviderIncident[] = [];
  let unmatched = 0;
  for (const inc of data.incidents) {
    const p = inc.properties ?? {};
    const category = p.iconCategory ?? 0;
    if (SKIPPED_CATEGORIES.has(category) || !p.id) continue;
    const line = toLine(inc.geometry);
    const linkIds = matchTouchedLinks(line, links);
    if (linkIds.length === 0) {
      unmatched++;
      continue;
    }
    const closure = category === 8 || p.magnitudeOfDelay === 4;
    const capacityFactor = closure ? 0 : category === 7 ? 0.5 : (MAGNITUDE_FACTOR[p.magnitudeOfDelay ?? 0] ?? 0.85);
    const what = (p.events ?? []).map((e) => e.description).filter(Boolean).join(', ') || 'Incidencia';
    const where = [p.from, p.to].filter(Boolean).join(' → ');
    const until = p.endTime ? Date.parse(p.endTime) : Number.NaN;
    for (const linkId of linkIds) {
      incidents.push({
        source: 'tomtom',
        externalId: p.id,
        linkId,
        type: closure ? 'closure' : 'capacity',
        capacityFactor,
        description: where ? `${what} (${where})` : what,
        observedAt,
        ...(Number.isFinite(until) ? { until } : {}),
      });
    }
  }
  return { incidents, unmatched };
}

export interface TomTomProviderOptions {
  apiKey: string;
  limits: ProviderLimits;
  pollSec: number;
  ttlMs: number;
  fetch?: FetchLike;
  now?: () => number;
}

export class TomTomProvider implements Provider {
  readonly id = 'tomtom' as const;
  readonly ttlMs: number;
  readonly limits: ProviderLimits;
  readonly pollSec: number;
  private readonly apiKey: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(opts: TomTomProviderOptions) {
    this.apiKey = opts.apiKey;
    this.limits = opts.limits;
    this.pollSec = opts.pollSec;
    this.ttlMs = opts.ttlMs;
    this.fetchFn = opts.fetch ?? defaultFetch();
    this.now = opts.now ?? Date.now;
  }

  requestCost(links: LinkGeometry[]): number {
    return links.filter((l) => l.path.length >= 2).length + 1;
  }

  async poll(links: LinkGeometry[], signal: AbortSignal): Promise<PollResult> {
    const key = encodeURIComponent(this.apiKey);
    const observations: LinkObservation[] = [];
    let unmatched = 0;
    let failures = 0;
    let lastError: unknown;

    for (const link of links) {
      if (link.path.length < 2) continue;
      const m = midpoint(link.path);
      const url = `${FLOW_URL}?point=${m.lat.toFixed(6)},${m.lng.toFixed(6)}&unit=KMPH&key=${key}`;
      try {
        const data = await fetchJson<TomTomFlowResponse>(this.fetchFn, url, { signal });
        const obs = parseTomTomFlow(data, link, this.now());
        if (obs) observations.push(obs);
        else unmatched++;
      } catch (err) {
        // Credentials, quota and timeouts affect every request: stop now.
        if (err instanceof ProviderError && err.kind !== 'http' && err.kind !== 'malformed') throw err;
        failures++;
        lastError = err;
      }
    }

    const result: PollResult = { observations };
    const bbox = linksBbox(links);
    if (bbox) {
      const url =
        `${INCIDENTS_URL}?bbox=${bbox.map((v) => v.toFixed(5)).join(',')}` +
        `&fields=${encodeURIComponent(INCIDENT_FIELDS)}&language=es-ES&timeValidityFilter=present&key=${key}`;
      const data = await fetchJson<TomTomIncidentsResponse>(this.fetchFn, url, { signal });
      const parsed = parseTomTomIncidents(data, links, this.now());
      result.incidents = parsed.incidents;
      unmatched += parsed.unmatched;
    }
    if (observations.length === 0 && failures > 0) throw lastError;
    result.unmatched = unmatched;
    return result;
  }
}
