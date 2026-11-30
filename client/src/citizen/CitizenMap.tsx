import { useMemo } from 'react';
import type { CitizenCorridor } from '../../../shared/citizen';
import type { LatLng } from '../../../shared/types';

export type CitizenMapScope = 'palma' | 'mallorca';

interface CitizenMapProps {
  scope: CitizenMapScope;
  segments: CitizenCorridor[];
  /** Corridors to avoid (affected by an active advisory). */
  affectedIds: ReadonlySet<string>;
  /** Recommended alternative corridors. */
  alternativeIds: ReadonlySet<string>;
}

const VIEW_W = 400;
const VIEW_H = 300;
const PAD = 14;
interface Bounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}
const PALMA_BOUNDS: Bounds = { minLat: 39.535, maxLat: 39.63, minLng: 2.59, maxLng: 2.75 };

/** Tight box around the given corridors (the modelled network covers only part of the island). */
function boundsOf(segments: Array<{ path: LatLng[] }>): Bounds {
  const points = segments.flatMap((seg) => seg.path);
  if (points.length === 0) return PALMA_BOUNDS;
  return {
    minLat: Math.min(...points.map((p) => p.lat)),
    maxLat: Math.max(...points.map((p) => p.lat)),
    minLng: Math.min(...points.map((p) => p.lng)),
    maxLng: Math.max(...points.map((p) => p.lng)),
  };
}
const COS_LAT = Math.cos((39.6 * Math.PI) / 180);

export function loadColor(loadPct: number): string {
  if (loadPct >= 75) return '#ef4444';
  if (loadPct >= 55) return '#f59e0b';
  return '#22c55e';
}

/** Non-interactive road sketch coloured by load; needs no map provider or API key. */
export function CitizenMap({ scope, segments, affectedIds, alternativeIds }: CitizenMapProps) {
  const visible = useMemo(
    () => (scope === 'palma' ? segments : segments.filter((s) => s.scope === 'island')),
    [scope, segments]
  );
  const bounds = useMemo(
    () => (scope === 'palma' ? PALMA_BOUNDS : boundsOf(visible)),
    [scope, visible]
  );
  const toPoints = (path: LatLng[]) => {
    const width = Math.max(1e-6, (bounds.maxLng - bounds.minLng) * COS_LAT);
    const height = Math.max(1e-6, bounds.maxLat - bounds.minLat);
    const scale = Math.min((VIEW_W - 2 * PAD) / width, (VIEW_H - 2 * PAD) / height);
    const offsetX = (VIEW_W - width * scale) / 2;
    const offsetY = (VIEW_H - height * scale) / 2;
    return path
      .map(
        (pt) =>
          `${(offsetX + (pt.lng - bounds.minLng) * COS_LAT * scale).toFixed(1)},${(
            offsetY +
            (bounds.maxLat - pt.lat) * scale
          ).toFixed(1)}`
      )
      .join(' ');
  };

  const ordered = [...visible].sort(
    (a, b) => Number(alternativeIds.has(a.id)) - Number(alternativeIds.has(b.id))
  );

  return (
    <svg
      className="cz-map"
      viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
      role="img"
      aria-label={`Mapa esquemático de carreteras de ${
        scope === 'palma' ? 'Palma' : 'Mallorca'
      } coloreadas según la carga de tráfico`}
    >
      {ordered.map((seg) => {
        const points = toPoints(seg.path);
        const isAlternative = alternativeIds.has(seg.id);
        const isAffected = affectedIds.has(seg.id);
        return (
          <g key={seg.id}>
            {isAlternative && <polyline className="cz-map-halo" points={points} />}
            <polyline
              className="cz-map-road"
              points={points}
              stroke={seg.googleRestricted || seg.currentLoadPct === undefined ? '#64748b' : loadColor(seg.currentLoadPct)}
              strokeWidth={isAlternative || isAffected ? 4.5 : 2.6}
              strokeDasharray={isAffected ? '7 5' : undefined}
            />
          </g>
        );
      })}
    </svg>
  );
}
