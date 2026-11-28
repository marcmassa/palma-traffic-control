import type { LatLng } from '../../shared/types';

export interface NodeCluster<T extends LatLng & { id: string }> {
  id: string;
  members: T[];
  lat: number;
  lng: number;
}

/**
 * Greedy distance clustering: each point joins the first cluster whose centre is
 * within `radius` (same units as lat/lng, longitude corrected for latitude).
 * Deterministic for a given input order, so cluster ids are stable between ticks.
 */
export function clusterNodes<T extends LatLng & { id: string }>(
  points: T[],
  radius: number
): NodeCluster<T>[] {
  const clusters: NodeCluster<T>[] = [];
  for (const p of points) {
    const cosLat = Math.cos((p.lat * Math.PI) / 180);
    const hit = clusters.find(
      (c) => Math.hypot(c.lat - p.lat, (c.lng - p.lng) * cosLat) <= radius
    );
    if (hit) {
      hit.members.push(p);
      hit.lat = hit.members.reduce((acc, m) => acc + m.lat, 0) / hit.members.length;
      hit.lng = hit.members.reduce((acc, m) => acc + m.lng, 0) / hit.members.length;
    } else {
      clusters.push({ id: p.id, members: [p], lat: p.lat, lng: p.lng });
    }
  }
  for (const c of clusters) {
    if (c.members.length > 1) c.id = `cluster:${c.members.map((m) => m.id).join('+')}`;
  }
  return clusters;
}
