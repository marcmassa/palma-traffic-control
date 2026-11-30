import { readFileSync } from 'node:fs';
import type { LatLng } from '../../../shared/types.js';
import type { LinkGeometry } from '../types.js';

/** Test-only helpers: fixture loading and synthetic links around Palma. */

const DIR = new URL('./', import.meta.url);

export const readFixture = (name: string): string => readFileSync(new URL(name, DIR), 'utf8');
export const jsonFixture = <T = unknown>(name: string): T => JSON.parse(readFixture(name)) as T;

/** Shifts a path north (positive) or south (negative) by `meters`. */
export function shiftNorth(path: LatLng[], meters: number): LatLng[] {
  return path.map((p) => ({ lat: p.lat + meters / 111_320, lng: p.lng }));
}

/** Eastbound link along lat 39.5700 (Gabriel Alomar-like), ~860 m. */
export const EAST: LinkGeometry = {
  linkId: 'seg-east',
  path: [
    { lat: 39.57, lng: 2.65 },
    { lat: 39.57, lng: 2.66 },
  ],
};

/** Opposite carriageway 15 m south, westbound. */
export const WEST: LinkGeometry = {
  linkId: 'seg-west',
  path: shiftNorth([...EAST.path].reverse(), -15),
};

/** Northbound link along lng 2.6400. */
export const NORTH: LinkGeometry = {
  linkId: 'seg-north',
  path: [
    { lat: 39.58, lng: 2.64 },
    { lat: 39.59, lng: 2.64 },
  ],
};

export const TEST_LINKS: LinkGeometry[] = [EAST, WEST, NORTH];

/** Link that follows a TomTom flow fixture's own geometry (every 5th point). */
export function linkFromTomTomFlow(name: string, linkId: string): LinkGeometry {
  const data = jsonFixture<{ flowSegmentData: { coordinates: { coordinate: Array<{ latitude: number; longitude: number }> } } }>(name);
  const pts = data.flowSegmentData.coordinates.coordinate.map((c) => ({ lat: c.latitude, lng: c.longitude }));
  return { linkId, path: pts.filter((_, i) => i % 5 === 0 || i === pts.length - 1) };
}

/** Minimal fetch stub: routes by URL substring, counts calls, records URLs. */
export function stubFetch(routes: Array<[match: string, respond: () => Response | Promise<Response>]>) {
  const calls: string[] = [];
  const fetch = async (input: string): Promise<Response> => {
    calls.push(input);
    const hit = routes.find(([m]) => input.includes(m));
    if (!hit) return new Response('not found', { status: 404 });
    return hit[1]();
  };
  return { fetch, calls };
}

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
