import type { LatLng } from '../../shared/types.js';
import { defaultFetch, fetchText } from './http.js';
import { matchPoint } from './mapMatch.js';
import {
  type FetchLike,
  type LinkGeometry,
  type PollResult,
  type Provider,
  ProviderError,
  type ProviderIncident,
  type ProviderLimits,
} from './types.js';

/**
 * DGT DATEX II v3 SituationPublication (keyless, `DGT_DATEX_ENABLED=1`) (R14).
 * Feed: https://nap.dgt.es/dataset/incidencias-dgt-datex2-v3-7 (whole of Spain
 * except Catalonia and the Basque Country; Illes Balears included — Q1).
 * The national file is ~4 MB, so records are pre-filtered to Mallorca by
 * coordinates before map-matching. Parsed with targeted regexes: the profile is
 * flat and fixed, and the server has no XML dependency.
 */

export const DGT_FEED_URL = 'https://nap.dgt.es/datex2/v3/dgt/SituationPublication/datex2_v37.xml';

/** Mallorca bounding box (pre-filter only; R4 matching decides). */
const MALLORCA = { south: 39.25, north: 40.0, west: 2.3, east: 3.5 };

const DIRECTION_DEG: Record<string, number> = {
  northBound: 0,
  northEastBound: 45,
  eastBound: 90,
  southEastBound: 135,
  southBound: 180,
  southWestBound: 225,
  westBound: 270,
  northWestBound: 315,
};

const MANAGEMENT: Record<string, { factor: number; label: string; closure?: boolean }> = {
  roadClosed: { factor: 0, label: 'Carretera cortada', closure: true },
  carriagewayClosures: { factor: 0, label: 'Calzada cortada', closure: true },
  laneClosures: { factor: 0.6, label: 'Carril cortado' },
  narrowLanes: { factor: 0.8, label: 'Carriles estrechos' },
  singleAlternateLineTraffic: { factor: 0.5, label: 'Paso alternativo' },
};

/** Record types that describe flow, already covered by flow providers. */
const SKIPPED_TYPES = new Set(['AbnormalTraffic', 'SpeedManagement']);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string): string => s.replace(/&(amp|lt|gt|quot|apos);/g, (_m, e: string) => ENTITIES[e]).trim();
const first = (block: string, tag: string): string | undefined => {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`));
  return m ? decode(m[1]) : undefined;
};

function inMallorca(p: LatLng): boolean {
  return p.lat >= MALLORCA.south && p.lat <= MALLORCA.north && p.lng >= MALLORCA.west && p.lng <= MALLORCA.east;
}

export function parseDatexSituations(
  xml: string,
  links: LinkGeometry[],
  observedAt: number
): { incidents: ProviderIncident[]; unmatched: number } {
  if (typeof xml !== 'string' || !xml.includes('SituationPublication')) {
    throw new ProviderError('malformed', 'DATEX II sin SituationPublication');
  }
  const incidents: ProviderIncident[] = [];
  const seen = new Set<string>();
  let unmatched = 0;

  const recordRe = /<sit:situationRecord\s+xsi:type="sit:([A-Za-z]+)"\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/sit:situationRecord>/g;
  for (const m of xml.matchAll(recordRe)) {
    const [, recordType, recordId, body] = m;
    if (SKIPPED_TYPES.has(recordType)) continue;
    const status = first(body, 'com:validityStatus');
    if (status && status !== 'active') continue;

    const points: LatLng[] = [];
    for (const c of body.matchAll(
      /<loc:latitude>([^<]+)<\/loc:latitude>\s*<loc:longitude>([^<]+)<\/loc:longitude>/g
    )) {
      const p = { lat: Number.parseFloat(c[1]), lng: Number.parseFloat(c[2]) };
      if (Number.isFinite(p.lat) && Number.isFinite(p.lng)) points.push(p);
    }
    if (!points.some(inMallorca)) continue;

    const direction = first(body, 'loc:tpegDirection');
    const headingDeg = direction ? DIRECTION_DEG[direction] : undefined;
    const linkIds = new Set<string>();
    for (const p of points) {
      const id = matchPoint(p, links, { headingDeg });
      if (id) linkIds.add(id);
    }
    if (linkIds.size === 0) {
      unmatched++;
      continue;
    }

    const management = MANAGEMENT[first(body, 'sit:roadOrCarriagewayOrLaneManagementType') ?? ''];
    const cause = first(body, 'sit:causeType');
    const factor = management?.factor ?? (/Obstruction|Accident/.test(recordType) ? 0.7 : 0.8);
    const closure = management?.closure ?? false;
    const label =
      management?.label ??
      (/Obstruction/.test(recordType) ? 'Obstáculo en la calzada' : recordType === 'Accident' ? 'Accidente' : 'Incidencia');
    const road = first(body, 'loc:roadName');
    const km = first(body, 'lse:kilometerPoint');
    const description = [
      label,
      cause === 'roadMaintenance' ? 'por obras' : undefined,
      road ? `en ${road}` : undefined,
      km ? `km ${km}` : undefined,
    ]
      .filter(Boolean)
      .join(' ');
    const end = first(body, 'com:overallEndTime');
    const until = end ? Date.parse(end) : Number.NaN;

    for (const linkId of linkIds) {
      const key = `${recordId}|${linkId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      incidents.push({
        source: 'dgt',
        externalId: recordId,
        linkId,
        type: closure ? 'closure' : 'capacity',
        capacityFactor: factor,
        description,
        observedAt,
        ...(Number.isFinite(until) ? { until } : {}),
      });
    }
  }
  return { incidents, unmatched };
}

export interface DgtProviderOptions {
  limits: ProviderLimits;
  pollSec: number;
  ttlMs: number;
  url?: string;
  fetch?: FetchLike;
  now?: () => number;
}

export class DgtProvider implements Provider {
  readonly id = 'dgt' as const;
  readonly ttlMs: number;
  readonly limits: ProviderLimits;
  readonly pollSec: number;
  private readonly url: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(opts: DgtProviderOptions) {
    this.limits = opts.limits;
    this.pollSec = opts.pollSec;
    this.ttlMs = opts.ttlMs;
    this.url = opts.url ?? DGT_FEED_URL;
    this.fetchFn = opts.fetch ?? defaultFetch();
    this.now = opts.now ?? Date.now;
  }

  async poll(links: LinkGeometry[], signal: AbortSignal): Promise<PollResult> {
    const xml = await fetchText(this.fetchFn, this.url, { signal, headers: { Accept: 'application/xml' } });
    return parseDatexSituations(xml, links, this.now());
  }
}
