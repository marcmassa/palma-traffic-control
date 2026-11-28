import type { CorridorSegment, LatLng, LiveSpeed, LiveTrafficSpan } from '../../shared/types.js';

/**
 * Google Routes API (v2) client used to turn each schematic corridor into the
 * real road it follows, with live traffic per stretch (TRAFFIC_ON_POLYLINE).
 *
 * Docs: https://developers.google.com/maps/documentation/routes/compute_route_directions
 */

const ROUTES_ENDPOINT = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const FIELD_MASK = [
  'routes.duration',
  'routes.staticDuration',
  'routes.distanceMeters',
  'routes.polyline.encodedPolyline',
  'routes.travelAdvisory.speedReadingIntervals',
].join(',');

/** Max simultaneous requests to Google (keeps us far from per-minute quotas). */
const CONCURRENCY = 6;
/** Douglas–Peucker tolerance in metres: keeps street-level shape, drops noise. */
const SIMPLIFY_TOLERANCE_M = 4;

export interface GoogleSegmentLive {
  delayFactor: number;
  liveDurationSec: number;
  staticDurationSec: number;
  distanceMeters: number;
  path: LatLng[];
  spans: LiveTrafficSpan[];
}

interface RoutesResponse {
  routes?: Array<{
    duration?: string;
    staticDuration?: string;
    distanceMeters?: number;
    polyline?: { encodedPolyline?: string };
    travelAdvisory?: {
      speedReadingIntervals?: Array<{
        startPolylinePointIndex?: number;
        endPolylinePointIndex?: number;
        speed?: LiveSpeed | 'SPEED_UNSPECIFIED';
      }>;
    };
  }>;
}

/** Decodes a Google encoded polyline (precision 5). */
export function decodePolyline(encoded: string): LatLng[] {
  const points: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    for (const axis of [0, 1]) {
      let result = 0;
      let shift = 0;
      let byte: number;
      do {
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20 && index < encoded.length);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === 0) lat += delta;
      else lng += delta;
    }
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

function toMeters(origin: LatLng, p: LatLng): { x: number; y: number } {
  const k = 111_320;
  return {
    x: (p.lng - origin.lng) * k * Math.cos((origin.lat * Math.PI) / 180),
    y: (p.lat - origin.lat) * k,
  };
}

function perpendicularDistance(p: LatLng, a: LatLng, b: LatLng): number {
  const pp = toMeters(a, p);
  const bb = toMeters(a, b);
  const len2 = bb.x * bb.x + bb.y * bb.y;
  if (len2 === 0) return Math.hypot(pp.x, pp.y);
  const t = Math.max(0, Math.min(1, (pp.x * bb.x + pp.y * bb.y) / len2));
  return Math.hypot(pp.x - t * bb.x, pp.y - t * bb.y);
}

/** Douglas–Peucker simplification (iterative, tolerance in metres). */
export function simplifyPath(path: LatLng[], toleranceM = SIMPLIFY_TOLERANCE_M): LatLng[] {
  if (path.length <= 2) return path.slice();
  const keep = new Uint8Array(path.length);
  keep[0] = 1;
  keep[path.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, path.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let maxDist = 0;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const d = perpendicularDistance(path[i], path[start], path[end]);
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxIdx !== -1 && maxDist > toleranceM) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }
  return path.filter((_, i) => keep[i] === 1);
}

function parseDurationSec(value: string | undefined): number {
  if (!value) return Number.NaN;
  return Number.parseFloat(value.replace('s', ''));
}

/**
 * Converts one Routes API response into live corridor data. Exported for tests.
 * Returns null if the response lacks the fields we need.
 */
export function parseRoutesResponse(data: RoutesResponse): GoogleSegmentLive | null {
  const route = data.routes?.[0];
  const encoded = route?.polyline?.encodedPolyline;
  const liveSec = parseDurationSec(route?.duration);
  const staticSec = parseDurationSec(route?.staticDuration);
  if (!route || !encoded || !(staticSec > 0) || !Number.isFinite(liveSec)) return null;

  const fullPath = decodePolyline(encoded);
  if (fullPath.length < 2) return null;

  const intervals = route.travelAdvisory?.speedReadingIntervals ?? [];
  const spans: LiveTrafficSpan[] = [];
  for (const it of intervals) {
    // proto3 omits zero values: a missing start index means 0.
    const start = it.startPolylinePointIndex ?? 0;
    const end = Math.min(it.endPolylinePointIndex ?? fullPath.length - 1, fullPath.length - 1);
    if (end <= start) continue;
    const speed: LiveSpeed =
      it.speed === 'SLOW' || it.speed === 'TRAFFIC_JAM' ? it.speed : 'NORMAL';
    spans.push({ speed, path: simplifyPath(fullPath.slice(start, end + 1)) });
  }
  if (spans.length === 0) {
    spans.push({ speed: 'NORMAL', path: simplifyPath(fullPath) });
  }

  return {
    delayFactor: liveSec / staticSec,
    liveDurationSec: Math.round(liveSec),
    staticDurationSec: Math.round(staticSec),
    distanceMeters: route.distanceMeters ?? 0,
    path: simplifyPath(fullPath),
    spans,
  };
}

/** Body for computeRoutes: interior schematic points become pass-through vias. */
export function buildRoutesRequest(path: LatLng[]): Record<string, unknown> {
  const toWaypoint = (p: LatLng, via = false) => ({
    location: { latLng: { latitude: p.lat, longitude: p.lng } },
    ...(via ? { via: true } : {}),
  });
  return {
    origin: toWaypoint(path[0]),
    destination: toWaypoint(path[path.length - 1]),
    intermediates: path.slice(1, -1).slice(0, 25).map((p) => toWaypoint(p, true)),
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_AWARE_OPTIMAL',
    extraComputations: ['TRAFFIC_ON_POLYLINE'],
    polylineQuality: 'HIGH_QUALITY',
    languageCode: 'es-ES',
    units: 'METRIC',
  };
}

async function fetchSegmentLive(
  apiKey: string,
  path: LatLng[],
  signal: AbortSignal
): Promise<GoogleSegmentLive | { error: string }> {
  const response = await fetch(ROUTES_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': FIELD_MASK,
    },
    body: JSON.stringify(buildRoutesRequest(path)),
    signal,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    return { error: body.error?.message ?? `HTTP ${response.status}` };
  }
  const parsed = parseRoutesResponse((await response.json()) as RoutesResponse);
  return parsed ?? { error: 'Respuesta sin polilínea ni duración' };
}

export interface GoogleSyncResult {
  live: Record<string, GoogleSegmentLive>;
  errors: string[];
}

/**
 * Fetches live data for every corridor. `schematicPaths` must be the original
 * hand-drawn paths (not previously snapped ones) so vias stay stable.
 */
export async function fetchLiveNetwork(
  apiKey: string,
  segments: Pick<CorridorSegment, 'id'>[],
  schematicPaths: Map<string, LatLng[]>,
  timeoutMs = 15_000
): Promise<GoogleSyncResult> {
  const live: Record<string, GoogleSegmentLive> = {};
  const errors: string[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const queue = segments.slice();
  async function worker(): Promise<void> {
    for (let seg = queue.shift(); seg; seg = queue.shift()) {
      const path = schematicPaths.get(seg.id);
      if (!path || path.length < 2) continue;
      try {
        const res = await fetchSegmentLive(apiKey, path, controller.signal);
        if ('error' in res) errors.push(`${seg.id}: ${res.error}`);
        else live[seg.id] = res;
      } catch (err) {
        errors.push(`${seg.id}: ${(err as Error).message}`);
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  } finally {
    clearTimeout(timer);
  }
  return { live, errors };
}
