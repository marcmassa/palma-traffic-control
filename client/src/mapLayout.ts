import type { LatLng, MapScope } from '../../shared/types';
import { clusterNodes, type NodeCluster } from './mapClustering';

/**
 * Pure geometry for the vector map: projection, zoom around a point, level of
 * detail and screen-space label placement. No React, so it is unit-tested.
 */

export const VIEW_W = 1000;
export const VIEW_H = 680;

/**
 * One continuous projection for the whole island (equirectangular, longitude
 * corrected by cos(lat)) so the user can zoom smoothly from Mallorca to a street.
 */
const WORLD = { minLat: 39.2, maxLat: 40.02, minLng: 2.28, maxLng: 3.55 };
export const COS_LAT = Math.cos((39.6 * Math.PI) / 180);
export const WORLD_SCALE = Math.min(
  VIEW_W / ((WORLD.maxLng - WORLD.minLng) * COS_LAT),
  VIEW_H / (WORLD.maxLat - WORLD.minLat)
);
const WORLD_OFFSET_X = (VIEW_W - (WORLD.maxLng - WORLD.minLng) * COS_LAT * WORLD_SCALE) / 2;
const WORLD_OFFSET_Y = (VIEW_H - (WORLD.maxLat - WORLD.minLat) * WORLD_SCALE) / 2;

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface View {
  k: number;
  tx: number;
  ty: number;
}

/** A label that wants a screen rectangle; `force` (the selected element) is always drawn. */
export interface LabelCandidate {
  id: string;
  rect: Rect;
  force?: boolean;
}

export const MIN_K = 0.8;
export const MAX_K = 90;
/** Level-of-detail thresholds (k = zoom factor over the island view). */
export const K_URBAN = 6; // urban signals, corridors and panels appear
export const K_LABELS = 14; // node badges and speed pills for every node
export const K_STREET_NAMES = 22; // street names drawn along corridors
export const CLUSTER_RADIUS_PX = 30;

export const SCOPE_BOUNDS: Record<
  MapScope,
  { minLat: number; maxLat: number; minLng: number; maxLng: number }
> = {
  mallorca: { minLat: 39.26, maxLat: 39.97, minLng: 2.33, maxLng: 3.48 },
  palma: { minLat: 39.548, maxLat: 39.598, minLng: 2.612, maxLng: 2.695 },
};

export function project(pt: LatLng): Point {
  return {
    x: WORLD_OFFSET_X + (pt.lng - WORLD.minLng) * COS_LAT * WORLD_SCALE,
    y: WORLD_OFFSET_Y + (WORLD.maxLat - pt.lat) * WORLD_SCALE,
  };
}

export function clampK(k: number): number {
  return Math.max(MIN_K, Math.min(MAX_K, k));
}

export function fitView(scope: MapScope): View {
  const b = SCOPE_BOUNDS[scope];
  const a = project({ lat: b.maxLat, lng: b.minLng });
  const c = project({ lat: b.minLat, lng: b.maxLng });
  const k = Math.min(VIEW_W / (c.x - a.x), VIEW_H / (c.y - a.y)) * 0.94;
  return { k, tx: VIEW_W / 2 - k * ((a.x + c.x) / 2), ty: VIEW_H / 2 - k * ((a.y + c.y) / 2) };
}

/** Scales the view by `factor` (k clamped to [MIN_K, MAX_K]) keeping `anchor` fixed on screen. */
export function zoomAt(view: View, factor: number, anchor: Point): View {
  const k = clampK(view.k * factor);
  const r = k / view.k;
  return { k, tx: anchor.x - (anchor.x - view.tx) * r, ty: anchor.y - (anchor.y - view.ty) * r };
}

/** Screen position of a geographic point under a view. */
export function toScreen(view: View, pt: LatLng): Point {
  const p = project(pt);
  return { x: view.tx + view.k * p.x, y: view.ty + view.k * p.y };
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * Greedy label placement. Marker rectangles are reserved first; candidates are
 * taken in the given (priority) order and kept only if they overlap nothing
 * already placed. `force` candidates are placed first, always kept, and reserve their space.
 */
export function placeLabels(markers: Rect[], candidates: LabelCandidate[]): Set<string> {
  const placed: Rect[] = [...markers];
  const kept = new Set<string>();
  // Forced (selected) labels reserve their space first so nothing can overlap them.
  const ordered = [...candidates.filter((c) => c.force), ...candidates.filter((c) => !c.force)];
  for (const c of ordered) {
    if (!c.force && placed.some((o) => overlaps(o, c.rect))) continue;
    placed.push(c.rect);
    kept.add(c.id);
  }
  return kept;
}

/**
 * Urban signals as drawn at zoom `k`: one group per signal from K_URBAN up,
 * clusters of nearby signals (CLUSTER_RADIUS_PX on screen) below it.
 */
export function groupUrbanSignals<T extends LatLng & { id: string }>(
  nodes: T[],
  k: number
): NodeCluster<T>[] {
  if (k >= K_URBAN) return nodes.map((n) => ({ id: n.id, members: [n], lat: n.lat, lng: n.lng }));
  return clusterNodes(nodes, CLUSTER_RADIUS_PX / (k * WORLD_SCALE * COS_LAT));
}
