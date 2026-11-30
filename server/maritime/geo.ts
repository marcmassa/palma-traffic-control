import type { LatLng } from '../../shared/types.js';

/** Small-area geometry for the maritime layer (flat-earth local ENU; Mallorca's ports are a few nm wide). */

export const NM_M = 1852;
export const KN_MS = NM_M / 3600;
const EARTH_R = 6_371_000;
const RAD = Math.PI / 180;

/** Great-circle distance in metres. */
export function distanceM(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from `a` to `b`, degrees clockwise from north in [0, 360). */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const y = Math.sin((b.lng - a.lng) * RAD) * Math.cos(b.lat * RAD);
  const x =
    Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) -
    Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos((b.lng - a.lng) * RAD);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}

/** Smallest absolute difference between two angles in degrees, in [0, 180]. */
export function angleDiffDeg(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** Local east/north offset of `p` from `origin`, in nautical miles. */
export function enuNm(origin: LatLng, p: LatLng): { x: number; y: number } {
  const y = ((p.lat - origin.lat) * RAD * EARTH_R) / NM_M;
  const x = ((p.lng - origin.lng) * RAD * EARTH_R * Math.cos(origin.lat * RAD)) / NM_M;
  return { x, y };
}

/** Point at east/north offset (nm) from `origin`. */
export function offsetNm(origin: LatLng, x: number, y: number): LatLng {
  return {
    lat: origin.lat + (y * NM_M) / EARTH_R / RAD,
    lng: origin.lng + (x * NM_M) / (EARTH_R * Math.cos(origin.lat * RAD)) / RAD,
  };
}

/** Ray-casting point-in-polygon (polygon given as its vertices, not closed). */
export function pointInPolygon(p: LatLng, poly: readonly LatLng[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.lat > p.lat !== b.lat > p.lat && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) {
      inside = !inside;
    }
  }
  return inside;
}

export function centroid(poly: readonly LatLng[]): LatLng {
  const n = Math.max(1, poly.length);
  return {
    lat: poly.reduce((s, p) => s + p.lat, 0) / n,
    lng: poly.reduce((s, p) => s + p.lng, 0) / n,
  };
}
