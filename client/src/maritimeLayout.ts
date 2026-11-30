import type { AtoN, LatLng, MaritimeState, PortZone, Vessel, VesselType } from '../../shared/types';
import { K_LABELS, K_URBAN, type LabelCandidate, placeLabels, type Point, type Rect } from './mapLayout';

/**
 * FEAT-009 R5: maritime layer for both maps, with the same level of detail and
 * label collision rules as the road elements:
 * - island view (vector k < K_URBAN, Google zoom < 12): a marker per port and the
 *   commercial vessels only, small, no labels;
 * - harbour view (up to K_LABELS / zoom 15): approach, anchorage and berth zones,
 *   every vessel as a heading-oriented symbol by type, AtoN beacons by status;
 * - detail view: plus labels, placed greedily after the road labels (markers first).
 * Pure functions: no React, unit-tested.
 */

export type MaritimeLod = 'island' | 'harbour' | 'detail';

/** Google zoom thresholds (same as GoogleMapsView's urban nodes / full labels). */
export const ZOOM_HARBOUR = 12;
export const ZOOM_DETAIL = 15;

export function lodForK(k: number): MaritimeLod {
  return k < K_URBAN ? 'island' : k < K_LABELS ? 'harbour' : 'detail';
}

export function lodForZoom(zoom: number): MaritimeLod {
  return zoom < ZOOM_HARBOUR ? 'island' : zoom < ZOOM_DETAIL ? 'harbour' : 'detail';
}

export const VESSEL_COLORS: Record<VesselType, string> = {
  ferry: '#38bdf8',
  passenger: '#a78bfa',
  cargo: '#facc15',
  tanker: '#fb923c',
  pleasure: '#f472b6',
  other: '#94a3b8',
};

export const VESSEL_TYPE_LABEL: Record<VesselType, string> = {
  ferry: 'Ferry',
  passenger: 'Crucero / pasaje',
  cargo: 'Carga',
  tanker: 'Petrolero',
  pleasure: 'Recreo',
  other: 'Otro buque',
};

export const ATON_COLORS: Record<NonNullable<AtoN['status']>, string> = {
  ok: '#22c55e',
  silent: '#f59e0b',
  'off-position': '#ef4444',
};

export const ZONE_COLORS: Record<ZoneShape['kind'], string> = {
  approach: '#22d3ee',
  anchorage: '#fbbf24',
  berths: '#60a5fa',
};

export interface VesselSymbol {
  id: string;
  position: LatLng;
  rotationDeg: number;
  color: string;
  type: VesselType;
  title: string;
  /** Label text (commercial name or type; never a pseudonym). */
  label: string;
  small: boolean;
}

export interface AtonSymbol {
  id: string;
  position: LatLng;
  color: string;
  status: NonNullable<AtoN['status']>;
  title: string;
  label: string;
}

export interface ZoneShape {
  id: string;
  portId: string;
  kind: 'approach' | 'anchorage' | 'berths';
  path: LatLng[];
  color: string;
  title: string;
}

export interface PortMarker {
  id: string;
  position: LatLng;
  title: string;
  alerts: number;
}

export interface MaritimeLayer {
  lod: MaritimeLod;
  zones: ZoneShape[];
  ports: PortMarker[];
  vessels: VesselSymbol[];
  atons: AtonSymbol[];
  showLabels: boolean;
}

const COMMERCIAL: ReadonlySet<VesselType> = new Set(['ferry', 'passenger', 'cargo', 'tanker']);

function centre(path: readonly LatLng[]): LatLng {
  const n = Math.max(1, path.length);
  return { lat: path.reduce((s, p) => s + p.lat, 0) / n, lng: path.reduce((s, p) => s + p.lng, 0) / n };
}

function vesselTitle(v: Vessel): string {
  const who = v.name ?? VESSEL_TYPE_LABEL[v.type];
  const eta = Object.entries(v.etaByPort ?? {})
    .map(([port, iso]) => ` · ETA ${port === 'palma' ? 'Palma' : 'Alcúdia'} ${String(iso).slice(11, 16)}`)
    .join('');
  return `${who} · ${VESSEL_TYPE_LABEL[v.type]} · ${v.sogKn.toFixed(1)} kn · rumbo ${Math.round(v.cogDeg)}°${eta}`;
}

export function maritimeLayer(m: MaritimeState | undefined, lod: MaritimeLod): MaritimeLayer {
  const empty: MaritimeLayer = { lod, zones: [], ports: [], vessels: [], atons: [], showLabels: false };
  if (!m) return empty;
  const island = lod === 'island';
  const ports: PortMarker[] = island
    ? m.ports.map((p: PortZone) => {
        const alerts = m.alerts.filter((a) => a.portId === p.id).length;
        const next = m.expected.find((e) => e.portId === p.id);
        return {
          id: p.id,
          position: centre(p.berths),
          alerts,
          title: `${p.name}${next ? ` · próxima llegada ${next.etaIso.slice(11, 16)}` : ''}${alerts ? ` · ${alerts} alertas` : ''}`,
        };
      })
    : [];
  const zones: ZoneShape[] = island
    ? []
    : m.ports.flatMap((p) =>
        (['approach', 'anchorage', 'berths'] as const).map((kind) => ({
          id: `${p.id}:${kind}`,
          portId: p.id,
          kind,
          path: p[kind],
          color: ZONE_COLORS[kind],
          title: `${p.name} · ${kind === 'approach' ? `canal de acceso (capacidad ${p.approachCapacity})` : kind === 'anchorage' ? `fondeadero (capacidad ${p.anchorageCapacity})` : 'atraques'}`,
        }))
      );
  const vessels: VesselSymbol[] = m.vessels
    .filter((v) => !island || COMMERCIAL.has(v.type))
    .map((v) => ({
      id: v.mmsi,
      position: { lat: v.lat, lng: v.lng },
      rotationDeg: v.headingDeg ?? v.cogDeg,
      color: VESSEL_COLORS[v.type],
      type: v.type,
      title: vesselTitle(v),
      label: v.name ?? VESSEL_TYPE_LABEL[v.type],
      small: island,
    }));
  const atons: AtonSymbol[] = island
    ? []
    : m.atons
        .filter((a) => a.lastSeen > 0 || a.registered)
        .map((a) => {
          const status = a.status ?? 'ok';
          return {
            id: a.id,
            position: { lat: a.lat, lng: a.lng },
            color: ATON_COLORS[status],
            status,
            label: a.name,
            title: `${a.name} · ${status === 'ok' ? 'en servicio' : status === 'silent' ? 'sin informar' : 'fuera de posición'}`,
          };
        });
  return { lod, zones, ports, vessels, atons, showLabels: lod === 'detail' };
}

/** Label priority: ferries and cruise ships first, then other commercial, then beacons, then the rest. */
function vesselRank(v: VesselSymbol): number {
  return v.type === 'ferry' || v.type === 'passenger' ? 3 : COMMERCIAL.has(v.type) ? 2 : 0;
}

/**
 * Marker rectangles and label candidates of the layer in screen space, to be added
 * after the road ones so road labels keep their priority (same greedy rule).
 */
export function maritimeLabelCandidates(
  layer: MaritimeLayer,
  toScreen: (p: LatLng) => Point
): { markers: Rect[]; candidates: LabelCandidate[] } {
  const markers: Rect[] = [];
  const candidates: LabelCandidate[] = [];
  for (const v of layer.vessels) {
    const p = toScreen(v.position);
    markers.push({ x: p.x - 6, y: p.y - 6, w: 12, h: 12 });
  }
  for (const a of layer.atons) {
    const p = toScreen(a.position);
    markers.push({ x: p.x - 5, y: p.y - 5, w: 10, h: 10 });
  }
  if (!layer.showLabels) return { markers, candidates };
  const labelRect = (p: Point, text: string): Rect => ({ x: p.x + 8, y: p.y - 7, w: Math.min(140, text.length * 5.6 + 8), h: 14 });
  const ranked = [
    ...layer.vessels.filter((v) => vesselRank(v) > 0).map((v) => ({ id: `vessel:${v.id}`, rank: vesselRank(v), at: v.position, text: v.label })),
    ...layer.atons.map((a) => ({ id: `aton:${a.id}`, rank: a.status === 'ok' ? 1 : 2.5, at: a.position, text: a.label })),
    ...layer.vessels.filter((v) => vesselRank(v) === 0).map((v) => ({ id: `vessel:${v.id}`, rank: 0, at: v.position, text: v.label })),
  ].sort((a, b) => b.rank - a.rank);
  for (const r of ranked) candidates.push({ id: r.id, rect: labelRect(toScreen(r.at), r.text) });
  return { markers, candidates };
}

/** Google map labels: same greedy placement, in Web Mercator pixels at `zoom`. */
export function googleMaritimeLabels(layer: MaritimeLayer, zoom: number): Set<string> {
  if (!layer.showLabels) return new Set();
  const scale = 256 * 2 ** zoom;
  const toScreen = (p: LatLng): Point => {
    const s = Math.sin((p.lat * Math.PI) / 180);
    return { x: ((p.lng + 180) / 360) * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
  };
  const { markers, candidates } = maritimeLabelCandidates(layer, toScreen);
  return placeLabels(markers, candidates);
}
