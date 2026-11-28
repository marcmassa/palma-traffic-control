import type { LatLng } from '../../shared/types.js';
import type { LinkGeometry } from './types.js';

/**
 * R4 — map-matching of provider points and polylines onto network links.
 * Anything farther than 30 m from every link is discarded. When the provider
 * gives a direction of travel, links whose bearing differs by more than 90°
 * are not candidates (keeps dual carriageways apart).
 */

export const MAX_MATCH_DISTANCE_M = 30;
const MAX_HEADING_DIFF_DEG = 90;
const M_PER_DEG = 111_320;

export interface MatchOptions {
  maxDistanceM?: number;
  /** Direction of travel in degrees (0 = north, clockwise), when known. */
  headingDeg?: number;
}

interface Projection {
  distanceM: number;
  /** Bearing of the link sub-segment nearest to the point. */
  bearingDeg: number;
}

function toXY(origin: LatLng, p: LatLng): { x: number; y: number } {
  return {
    x: (p.lng - origin.lng) * M_PER_DEG * Math.cos((origin.lat * Math.PI) / 180),
    y: (p.lat - origin.lat) * M_PER_DEG,
  };
}

export function bearingDeg(a: LatLng, b: LatLng): number {
  const v = toXY(a, b);
  return ((Math.atan2(v.x, v.y) * 180) / Math.PI + 360) % 360;
}

export function headingDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Distance (m) from a point to a polyline and the bearing of the nearest sub-segment. */
export function projectOnPath(p: LatLng, path: LatLng[]): Projection {
  if (path.length === 0) return { distanceM: Infinity, bearingDeg: 0 };
  if (path.length === 1) {
    const v = toXY(path[0], p);
    return { distanceM: Math.hypot(v.x, v.y), bearingDeg: 0 };
  }
  let best: Projection = { distanceM: Infinity, bearingDeg: 0 };
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    const pp = toXY(a, p);
    const bb = toXY(a, b);
    const len2 = bb.x * bb.x + bb.y * bb.y;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (pp.x * bb.x + pp.y * bb.y) / len2));
    const d = Math.hypot(pp.x - t * bb.x, pp.y - t * bb.y);
    if (d < best.distanceM) best = { distanceM: d, bearingDeg: bearingDeg(a, b) };
  }
  return best;
}

function headingOk(proj: Projection, headingDeg: number | undefined): boolean {
  return headingDeg === undefined || headingDiffDeg(proj.bearingDeg, headingDeg) <= MAX_HEADING_DIFF_DEG;
}

/** Nearest link within the distance limit, or null. */
export function matchPoint(p: LatLng, links: LinkGeometry[], opts: MatchOptions = {}): string | null {
  const max = opts.maxDistanceM ?? MAX_MATCH_DISTANCE_M;
  let bestId: string | null = null;
  let bestD = Infinity;
  for (const link of links) {
    const proj = projectOnPath(p, link.path);
    if (proj.distanceM > max || !headingOk(proj, opts.headingDeg)) continue;
    if (proj.distanceM < bestD) {
      bestD = proj.distanceM;
      bestId = link.linkId;
    }
  }
  return bestId;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Up to `n` points spread evenly along a polyline (vertices only). */
function samplePoints(line: LatLng[], n = 15): LatLng[] {
  if (line.length <= n) return line;
  const out: LatLng[] = [];
  for (let i = 0; i < n; i++) out.push(line[Math.round((i * (line.length - 1)) / (n - 1))]);
  return out;
}

/**
 * Link that a provider polyline follows: smallest median distance of its
 * sampled points, which must be ≤ the limit. With `useLineHeading`, the
 * polyline's own direction (first → last point) must agree with the link.
 */
export function matchPolyline(
  line: LatLng[],
  links: LinkGeometry[],
  opts: MatchOptions & { useLineHeading?: boolean } = {}
): string | null {
  if (line.length === 0) return null;
  if (line.length === 1) return matchPoint(line[0], links, opts);
  const max = opts.maxDistanceM ?? MAX_MATCH_DISTANCE_M;
  const heading =
    opts.headingDeg ?? (opts.useLineHeading ? bearingDeg(line[0], line[line.length - 1]) : undefined);
  const samples = samplePoints(line);
  const mid = line[line.length >> 1];
  let bestId: string | null = null;
  let bestD = Infinity;
  for (const link of links) {
    const d = median(samples.map((p) => projectOnPath(p, link.path).distanceM));
    if (d > max) continue;
    if (!headingOk(projectOnPath(mid, link.path), heading)) continue;
    if (d < bestD) {
      bestD = d;
      bestId = link.linkId;
    }
  }
  return bestId;
}

/** Every link that any point of the line touches within the limit (for incidents). */
export function matchTouchedLinks(line: LatLng[], links: LinkGeometry[], opts: MatchOptions = {}): string[] {
  const max = opts.maxDistanceM ?? MAX_MATCH_DISTANCE_M;
  const out: string[] = [];
  for (const link of links) {
    if (line.some((p) => projectOnPath(p, link.path).distanceM <= max)) out.push(link.linkId);
  }
  return out;
}

/** Point halfway along a path by vertex count (good enough for query points). */
export function midpoint(path: LatLng[]): LatLng {
  if (path.length === 0) return { lat: 0, lng: 0 };
  if (path.length % 2 === 1) return path[path.length >> 1];
  const a = path[path.length / 2 - 1];
  const b = path[path.length / 2];
  return { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
}
