import type { AdvisoryRoute, CitizenAdvisory, CitizenArrival, CorridorSegment, LatLng, NetworkKPIs } from './types.js';

/** Pure helpers for the citizen view, shared by server, client and tests. */

export const CITIZEN_VIEW_PATH = '/ciutada/';

export type CitizenCorridor = Pick<CorridorSegment, 'id' | 'name' | 'scope' | 'path'> & {
  /**
   * Load and travel time; omitted for `googleRestricted` links (FEAT-010 R12: the citizen
   * page has no Google map, so Google-derived values are not shown anywhere on it).
   */
  currentLoadPct?: number;
  travelTimeSec?: number;
  /** FEAT-010 R12: live value includes Google data; the (non-Google) citizen page shows "sin dato". */
  googleRestricted?: boolean;
};

export interface CitizenTrafficState {
  advisories: CitizenAdvisory[];
  googleLiveSegments: number;
  googleTrafficSyncedAt?: string;
  kpis: Pick<NetworkKPIs, 'activeBottlenecks' | 'avgWaitSeconds' | 'networkSaturationPct'>;
  /**
   * FEAT-010 R12: `simulation` = the network figures come from the traffic model
   * without Google or other live link data (absent from older servers).
   */
  kpiSource?: 'simulation';
  segments: CitizenCorridor[];
  /** FEAT-010 R13: provider ids whose data is in this state (attribution shown by the page). */
  attributions?: string[];
  /** FEAT-009 R20: expected ferry and cruise arrivals at Palma and Alcúdia with their road impact. */
  arrivals?: CitizenArrival[];
}

function formatPoint(pt: LatLng): string {
  return `${pt.lat.toFixed(5)},${pt.lng.toFixed(5)}`;
}

/** Point at `fraction` (0..1) of the path length, rounded to ~1 m. */
export function pointAlongPath(path: LatLng[], fraction: number): LatLng {
  if (path.length === 0) return { lat: 0, lng: 0 };
  const cosLat = Math.cos((path[0].lat * Math.PI) / 180);
  const lengths: number[] = [];
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    const length = Math.hypot(
      path[i].lat - path[i - 1].lat,
      (path[i].lng - path[i - 1].lng) * cosLat
    );
    lengths.push(length);
    total += length;
  }

  let remaining = Math.max(0, Math.min(1, fraction)) * total;
  let point = path[path.length - 1];
  for (let i = 0; i < lengths.length; i++) {
    if (remaining <= lengths[i] && lengths[i] > 0) {
      const t = remaining / lengths[i];
      point = {
        lat: path[i].lat + (path[i + 1].lat - path[i].lat) * t,
        lng: path[i].lng + (path[i + 1].lng - path[i].lng) * t,
      };
      break;
    }
    remaining -= lengths[i];
  }
  return { lat: Number(point.lat.toFixed(5)), lng: Number(point.lng.toFixed(5)) };
}

export interface MapsLinkOptions {
  /**
   * true (default): leave the origin out so the maps app starts from the device's
   * position, which is what lets it begin turn-by-turn navigation straight away.
   * false: start from the advisory's origin (the PMV panel); the app shows a preview.
   */
  fromCurrentLocation?: boolean;
}

/** Google Maps URLs (`/maps/dir/?api=1`): driving navigation through the alternative. */
export function buildGoogleMapsUrl(route: AdvisoryRoute, options: MapsLinkOptions = {}): string {
  const params = new URLSearchParams({ api: '1' });
  if (options.fromCurrentLocation === false) params.set('origin', formatPoint(route.origin));
  params.set('destination', formatPoint(route.destination));
  if (route.waypoints.length > 0) {
    params.set('waypoints', route.waypoints.map(formatPoint).join('|'));
  }
  params.set('travelmode', 'driving');
  params.set('dir_action', 'navigate');
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/**
 * Apple unified Maps URL (`maps.apple.com/directions`), the documented format that
 * accepts repeated `waypoint` parameters; the legacy `saddr`/`daddr` form has none.
 */
export function buildAppleMapsUrl(route: AdvisoryRoute, options: MapsLinkOptions = {}): string {
  const params = new URLSearchParams();
  if (options.fromCurrentLocation === false) params.set('source', formatPoint(route.origin));
  params.set('destination', formatPoint(route.destination));
  for (const waypoint of route.waypoints) params.append('waypoint', formatPoint(waypoint));
  params.set('mode', 'driving');
  return `https://maps.apple.com/directions?${params.toString()}`;
}

/** Advisories whose id is not in `seenIds`, in the order received. */
export function findNewAdvisories(
  seenIds: ReadonlySet<string>,
  advisories: CitizenAdvisory[]
): CitizenAdvisory[] {
  return advisories.filter((advisory) => !seenIds.has(advisory.id));
}

/**
 * Diversions and confirmed provider incidents raise a system notification; modelled
 * bottlenecks only show in the list. `live-jam` (Google) never reaches the citizen page
 * (FEAT-010 R12, decision 2026-11-29 c), so it is not notifiable.
 */
export function isNotifiable(advisory: CitizenAdvisory): boolean {
  return advisory.kind === 'diversion' || advisory.kind === 'incident';
}

export interface AdvisoryNotification {
  title: string;
  body: string;
  /** Same tag for the same advisory, so page and push never show it twice. */
  tag: string;
  /** Citizen view opened on this advisory. */
  url: string;
  googleMapsUrl?: string;
  appleMapsUrl?: string;
}

export function buildAdvisoryNotification(advisory: CitizenAdvisory): AdvisoryNotification {
  return {
    title: advisory.title,
    body: advisory.detail,
    tag: advisory.id,
    url: `${CITIZEN_VIEW_PATH}?aviso=${encodeURIComponent(advisory.id)}`,
    googleMapsUrl: advisory.route ? buildGoogleMapsUrl(advisory.route) : undefined,
    appleMapsUrl: advisory.route ? buildAppleMapsUrl(advisory.route) : undefined,
  };
}

export type TrafficLevel = 'fluid' | 'dense' | 'congested';

export function trafficLevelFromLoad(loadPct: number): TrafficLevel {
  if (loadPct >= 75) return 'congested';
  if (loadPct >= 55) return 'dense';
  return 'fluid';
}

export interface OverallTrafficStatus {
  level: TrafficLevel;
  label: string;
  summary: string;
}

export function overallTrafficStatus(
  kpis: Pick<NetworkKPIs, 'networkSaturationPct' | 'activeBottlenecks' | 'avgWaitSeconds'>
): OverallTrafficStatus {
  const level = trafficLevelFromLoad(kpis.networkSaturationPct);
  const label =
    level === 'congested' ? 'Tráfico congestionado' : level === 'dense' ? 'Tráfico denso' : 'Tráfico fluido';
  const points =
    kpis.activeBottlenecks === 0
      ? 'Sin puntos de retención'
      : kpis.activeBottlenecks === 1
        ? '1 punto de retención'
        : `${kpis.activeBottlenecks} puntos de retención`;
  return {
    level,
    label,
    summary: `${points} · espera media en semáforos ${kpis.avgWaitSeconds} s`,
  };
}
