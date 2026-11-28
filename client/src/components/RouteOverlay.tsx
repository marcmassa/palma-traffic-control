/** @jsxRuntime automatic @jsxImportSource react */
import type { CorridorSegment, LatLng, Route } from '../../../shared/types';

/** FEAT-004 R14: the routes of a selected plan or route query, drawn on both maps. */

export interface RouteSelection {
  /** What the routes come from, for the legend. */
  title: string;
  primary: Route;
  alternatives: Route[];
}

export interface RouteOverlayLine {
  routeId: string;
  kind: 'primary' | 'alternative';
  name: string;
  path: LatLng[];
  color: string;
  /** SVG dash pattern; empty for the solid primary. */
  dash: string;
  width: number;
  liveMin: number;
  /** Minutes saved against the primary (alternatives only). */
  savedMin: number;
  label: string;
}

export const PRIMARY_ROUTE_COLOR = '#f43f5e';
export const ALTERNATIVE_ROUTE_COLORS = ['#22d3ee', '#a3e635', '#facc15', '#c084fc'];

export function minutes(sec: number): number {
  return Math.max(0, Math.round(sec / 60));
}

/** Joined geometry of a route's corridors, in driving order. */
export function routePath(route: Route, segments: readonly CorridorSegment[]): LatLng[] {
  const byId = new Map(segments.map((s) => [s.id, s]));
  const path: LatLng[] = [];
  for (const id of route.linkIds) {
    const seg = byId.get(id);
    if (!seg) continue;
    path.push(...(path.length > 0 ? seg.path.slice(1) : seg.path));
  }
  return path;
}

/** Lines to draw for a selection: the primary solid, each alternative dashed in its own colour. */
export function buildRouteOverlay(
  selection: RouteSelection | null | undefined,
  segments: readonly CorridorSegment[]
): RouteOverlayLine[] {
  if (!selection) return [];
  const lines: RouteOverlayLine[] = [];
  const primaryMin = minutes(selection.primary.liveSec);
  lines.push({
    routeId: selection.primary.id,
    kind: 'primary',
    name: selection.primary.name,
    path: routePath(selection.primary, segments),
    color: PRIMARY_ROUTE_COLOR,
    dash: '',
    width: 6,
    liveMin: primaryMin,
    savedMin: 0,
    label: `Principal · ${primaryMin} min`,
  });
  selection.alternatives
    .filter((r) => r.id !== selection.primary.id)
    .forEach((route, i) => {
      const liveMin = minutes(route.liveSec);
      const savedMin = minutes(selection.primary.liveSec - route.liveSec);
      lines.push({
        routeId: route.id,
        kind: 'alternative',
        name: route.name,
        path: routePath(route, segments),
        color: ALTERNATIVE_ROUTE_COLORS[i % ALTERNATIVE_ROUTE_COLORS.length],
        dash: '10 6',
        width: 4,
        liveMin,
        savedMin,
        label: `${route.name} · ${liveMin} min${savedMin > 0 ? ` · ahorra ${savedMin} min` : ''}`,
      });
    });
  return lines;
}

/** SVG layer of the vector map; `toPoint` projects a coordinate into the current view. */
export function RouteOverlaySvg({
  lines,
  toPoint,
}: {
  lines: readonly RouteOverlayLine[];
  toPoint: (pt: LatLng) => { x: number; y: number };
}) {
  if (lines.length === 0) return null;
  const d = (path: LatLng[]) =>
    path
      .map((pt, i) => {
        const p = toPoint(pt);
        return `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
      })
      .join(' ');
  return (
    <g className="route-overlay" pointerEvents="none" aria-label="Rutas seleccionadas">
      {/* Alternatives first so the primary stays on top. */}
      {[...lines].reverse().map((line) => {
        if (line.path.length < 2) return null;
        const mid = toPoint(line.path[Math.floor(line.path.length / 2)]);
        return (
          <g key={line.routeId} data-route-id={line.routeId} data-route-kind={line.kind}>
            <path d={d(line.path)} fill="none" stroke="#020617" strokeOpacity={0.7} strokeWidth={line.width + 3} strokeLinecap="round" />
            <path
              d={d(line.path)}
              fill="none"
              stroke={line.color}
              strokeWidth={line.width}
              strokeDasharray={line.dash || undefined}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <text
              x={mid.x}
              y={mid.y - 10}
              textAnchor="middle"
              fill={line.color}
              stroke="#020617"
              strokeWidth={3}
              paintOrder="stroke"
              fontSize={11}
              fontWeight={700}
            >
              {line.label}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** Legend with each route's time and saving, shown over either map. */
export function RouteOverlayLegend({ title, lines, onClear }: { title: string; lines: readonly RouteOverlayLine[]; onClear?: () => void }) {
  if (lines.length === 0) return null;
  return (
    <div
      className="route-overlay-legend"
      aria-label="Leyenda de rutas"
      style={{
        position: 'absolute',
        insetBlockStart: '0.5rem',
        insetInlineEnd: '0.5rem',
        background: 'rgba(8, 13, 23, 0.9)',
        border: '1px solid var(--border-subtle, #334155)',
        borderRadius: 6,
        padding: '0.4rem 0.6rem',
        fontSize: '0.72rem',
        maxInlineSize: 280,
        zIndex: 5,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', marginBlockEnd: '0.25rem' }}>
        <strong>{title}</strong>
        {onClear && (
          <button type="button" className="btn" style={{ minBlockSize: 20, padding: '0 0.4rem', fontSize: '0.7rem' }} onClick={onClear}>
            Ocultar
          </button>
        )}
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.15rem' }}>
        {lines.map((line) => (
          <li key={line.routeId} data-route-kind={line.kind} style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
            <span
              aria-hidden="true"
              style={{
                inlineSize: 18,
                blockSize: 0,
                borderBlockStart: `3px ${line.kind === 'primary' ? 'solid' : 'dashed'} ${line.color}`,
              }}
            />
            <span>{line.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
