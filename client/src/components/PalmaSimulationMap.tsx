import { linkAttribution } from './DataSourcesPanel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { LocateFixed, Minus, Plus } from 'lucide-react';
import type {
  CorridorSegment,
  DynamicMessagePanel,
  IntersectionNode,
  LatLng,
  MapScope,
  MaritimeState,
} from '../../../shared/types';
import {
  clampK,
  fitView,
  groupUrbanSignals,
  K_LABELS,
  K_STREET_NAMES,
  K_URBAN,
  type LabelCandidate,
  placeLabels,
  project,
  type Rect,
  VIEW_H,
  VIEW_W,
  type View,
  zoomAt as zoomViewAt,
} from '../mapLayout';
import { type RouteOverlayLine, RouteOverlaySvg } from './RouteOverlay';
import { lodForK, maritimeLabelCandidates, maritimeLayer } from '../maritimeLayout';
import { MaritimeSvgLayer } from './MaritimeSvgLayer';
import { GOOGLE_RESTRICTED_COLOR, useSchematicPaths, vectorMapSegments } from '../compliance/vectorMapData';

interface PalmaSimulationMapProps {
  scope: MapScope;
  intersections: IntersectionNode[];
  segments: CorridorSegment[];
  panels: DynamicMessagePanel[];
  selectedId: string;
  selectedPanelId: string | null;
  onSelectIntersection: (id: string) => void;
  onSelectPanel: (panelId: string) => void;
  showCorridors: boolean;
  /** FEAT-005 R15: node id → minutes until its predicted bottleneck. */
  predictedBottlenecks?: ReadonlyMap<string, number>;
  /** FEAT-004 R14: selected primary and alternative routes. */
  routeOverlay?: readonly RouteOverlayLine[];
  /** FEAT-009 R5: vessels, AtoN beacons and port zones. */
  maritime?: MaritimeState;
}

function loadColor(loadPct: number): string {
  if (loadPct >= 75) return '#ef4444';
  if (loadPct >= 55) return '#f59e0b';
  return '#22c55e';
}

function signalHex(color: IntersectionNode['signalColor']): string {
  if (color === 'GREEN') return '#22c55e';
  if (color === 'AMBER') return '#f59e0b';
  return '#ef4444';
}

function streetLabel(name: string): string {
  return name.replace(/\s*\(.*\)\s*/g, '').trim();
}

// Mallorca island coastline polygon (clockwise from SW Andratx)
const MALLORCA_OUTLINE: LatLng[] = [
  { lat: 39.548, lng: 2.375 },
  { lat: 39.615, lng: 2.455 },
  { lat: 39.685, lng: 2.555 },
  { lat: 39.775, lng: 2.675 },
  { lat: 39.855, lng: 2.815 },
  { lat: 39.958, lng: 3.21 },
  { lat: 39.895, lng: 3.12 },
  { lat: 39.832, lng: 3.125 },
  { lat: 39.765, lng: 3.155 },
  { lat: 39.755, lng: 3.35 },
  { lat: 39.705, lng: 3.465 },
  { lat: 39.595, lng: 3.39 },
  { lat: 39.44, lng: 3.27 },
  { lat: 39.265, lng: 3.052 },
  { lat: 39.365, lng: 2.94 },
  { lat: 39.425, lng: 2.752 },
  { lat: 39.505, lng: 2.742 },
  { lat: 39.5515, lng: 2.678 },
  { lat: 39.5565, lng: 2.6685 },
  { lat: 39.5612, lng: 2.6608 },
  { lat: 39.5644, lng: 2.6538 },
  { lat: 39.565, lng: 2.6465 },
  { lat: 39.5675, lng: 2.6395 },
  { lat: 39.5648, lng: 2.6338 },
  { lat: 39.5588, lng: 2.629 },
  { lat: 39.5535, lng: 2.6258 },
  { lat: 39.5498, lng: 2.6225 },
  { lat: 39.545, lng: 2.615 },
  { lat: 39.485, lng: 2.515 },
  { lat: 39.515, lng: 2.43 },
];

const MA20_ARC: LatLng[] = [
  { lat: 39.559, lng: 2.619 },
  { lat: 39.574, lng: 2.624 },
  { lat: 39.5865, lng: 2.631 },
  { lat: 39.5912, lng: 2.6425 },
  { lat: 39.5906, lng: 2.654 },
  { lat: 39.5844, lng: 2.6682 },
  { lat: 39.575, lng: 2.673 },
  { lat: 39.5635, lng: 2.671 },
];

const PLACE_LABELS: Array<{ text: string; at: LatLng; minK: number; maxK: number; tone: 'land' | 'sea' }> = [
  { text: 'SERRA DE TRAMUNTANA', at: { lat: 39.77, lng: 2.74 }, minK: 0, maxK: 5, tone: 'land' },
  { text: 'BADIA D’ALCÚDIA', at: { lat: 39.81, lng: 3.22 }, minK: 0, maxK: 5, tone: 'sea' },
  { text: 'BADIA DE PALMA', at: { lat: 39.47, lng: 2.66 }, minK: 0, maxK: 7, tone: 'sea' },
  { text: 'PALMA', at: { lat: 39.585, lng: 2.66 }, minK: 0, maxK: K_URBAN, tone: 'land' },
  { text: 'La Seu / Parc de la Mar', at: { lat: 39.5672, lng: 2.6482 }, minK: 18, maxK: 999, tone: 'land' },
  { text: 'Castell de Bellver', at: { lat: 39.5638, lng: 2.6194 }, minK: 14, maxK: 999, tone: 'land' },
  { text: 'Port de Palma', at: { lat: 39.5585, lng: 2.6385 }, minK: 14, maxK: 999, tone: 'sea' },
  { text: 'Aeroport Son Sant Joan', at: { lat: 39.548, lng: 2.732 }, minK: 8, maxK: 999, tone: 'land' },
];

export function PalmaSimulationMap({
  scope,
  intersections,
  segments,
  panels,
  selectedId,
  selectedPanelId,
  onSelectIntersection,
  onSelectPanel,
  showCorridors,
  predictedBottlenecks,
  routeOverlay = [],
  maritime,
}: PalmaSimulationMapProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [view, setView] = useState<View>(() => fitView(scope));
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; orig: View }>({
    active: false,
    startX: 0,
    startY: 0,
    orig: view,
  });

  useEffect(() => {
    setView(fitView(scope));
  }, [scope]);

  /** Converts a client (screen) point into viewBox coordinates. */
  const toViewBox = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current;
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return { x: VIEW_W / 2, y: VIEW_H / 2 };
    const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return { x: pt.x, y: pt.y };
  }, []);

  const zoomAt = useCallback((factor: number, anchor = { x: VIEW_W / 2, y: VIEW_H / 2 }) => {
    setView((v) => zoomViewAt(v, factor, anchor));
  }, []);

  const zoomToPoints = useCallback((pts: LatLng[], minK: number) => {
    const xs = pts.map(project);
    const minX = Math.min(...xs.map((p) => p.x));
    const maxX = Math.max(...xs.map((p) => p.x));
    const minY = Math.min(...xs.map((p) => p.y));
    const maxY = Math.max(...xs.map((p) => p.y));
    const k = clampK(
      Math.max(minK, Math.min(VIEW_W / Math.max(1e-3, maxX - minX), VIEW_H / Math.max(1e-3, maxY - minY)) * 0.6)
    );
    setView({ k, tx: VIEW_W / 2 - k * ((minX + maxX) / 2), ty: VIEW_H / 2 - k * ((minY + maxY) / 2) });
  }, []);

  // Native, non-passive wheel listener so the page does not scroll while zooming
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: globalThis.WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022));
      zoomAt(factor, toViewBox(e.clientX, e.clientY));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [zoomAt, toViewBox]);

  const { k, tx, ty } = view;
  const toScreen = useCallback(
    (pt: LatLng) => {
      const p = project(pt);
      return { x: tx + k * p.x, y: ty + k * p.y };
    },
    [k, tx, ty]
  );
  const pathD = useCallback(
    (pts: LatLng[]) =>
      pts
        .map((pt, idx) => {
          const p = toScreen(pt);
          return `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
        })
        .join(' '),
    [toScreen]
  );

  const nodesById = useMemo(() => new Map(intersections.map((n) => [n.id, n])), [intersections]);

  const activeDivertedSegments = useMemo(() => {
    const set = new Set<string>();
    for (const p of panels) if (p.diversionPct > 0) set.add(p.alternativeSegmentId);
    return set;
  }, [panels]);

  const showUrban = k >= K_URBAN;
  // FEAT-009 R5: maritime layer with the same LOD thresholds as the road elements.
  const maritimeLod = lodForK(k);
  const seaLayer = useMemo(() => maritimeLayer(maritime, maritimeLod), [maritime, maritimeLod]);

  // FEAT-010 R12: schematic geometry only; Google-fed links drawn neutral, without load or times.
  const schematic = useSchematicPaths();
  const visibleSegments = useMemo(
    () => vectorMapSegments(segments, schematic).filter((s) => s.scope === 'island' || showUrban),
    [segments, schematic, showUrban]
  );

  // Screen-space clustering of urban signals at island zoom levels
  const nodeGroups = useMemo(() => {
    const urban = intersections.filter((n) => n.kind === 'urban-signal');
    const gateways = intersections.filter((n) => n.kind === 'island-gateway');
    const urbanGroups = groupUrbanSignals(urban, k);
    return [...urbanGroups, ...gateways.map((n) => ({ id: n.id, members: [n], lat: n.lat, lng: n.lng }))];
  }, [intersections, showUrban, k]);

  const visiblePanels = useMemo(
    () =>
      panels.filter(
        (p) => showUrban || p.id === selectedPanelId || nodesById.get(p.sourceNodeId)?.kind !== 'urban-signal'
      ),
    [panels, showUrban, selectedPanelId, nodesById]
  );

  function handlePointerDown(e: PointerEvent<SVGSVGElement>) {
    if ((e.target as Element).closest('[data-interactive]')) return;
    dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, orig: view };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: PointerEvent<SVGSVGElement>) {
    const drag = dragRef.current;
    if (!drag.active) return;
    const a = toViewBox(drag.startX, drag.startY);
    const b = toViewBox(e.clientX, e.clientY);
    setView({ k: drag.orig.k, tx: drag.orig.tx + (b.x - a.x), ty: drag.orig.ty + (b.y - a.y) });
  }

  function handlePointerUp(e: PointerEvent<SVGSVGElement>) {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
  }

  function handleDoubleClick(e: MouseEvent<SVGSVGElement>) {
    if ((e.target as Element).closest('[data-interactive]')) return;
    zoomAt(2, toViewBox(e.clientX, e.clientY));
  }

  function handleKeyActivate(e: KeyboardEvent<SVGGElement>, fn: () => void) {
    if (e.key === 'Enter') fn();
    else if (e.key === ' ') e.preventDefault();
  }

  function handleKeyUpActivate(e: KeyboardEvent<SVGGElement>, fn: () => void) {
    if (e.key === ' ') fn();
  }

  function handleMapKeyDown(e: KeyboardEvent<SVGSVGElement>) {
    const step = 40;
    if (e.key === '+' || e.key === '=') zoomAt(1.4);
    else if (e.key === '-') zoomAt(1 / 1.4);
    else if (e.key === 'ArrowLeft') setView((v) => ({ ...v, tx: v.tx + step }));
    else if (e.key === 'ArrowRight') setView((v) => ({ ...v, tx: v.tx - step }));
    else if (e.key === 'ArrowUp') setView((v) => ({ ...v, ty: v.ty + step }));
    else if (e.key === 'ArrowDown') setView((v) => ({ ...v, ty: v.ty - step }));
    else return;
    e.preventDefault();
  }

  const isDetailed = (node: IntersectionNode) =>
    node.kind === 'island-gateway' || node.id === selectedId || k >= K_LABELS;
  const nodeRadius = (node: IntersectionNode) =>
    node.kind === 'island-gateway' ? 12 : isDetailed(node) ? 15 : node.isBottleneck ? 9 : 7;
  const wantsBadge = (node: IntersectionNode) =>
    node.kind === 'island-gateway' || isDetailed(node) || node.isBottleneck;

  // Screen-space label placement: markers are reserved first, then labels by
  // priority (selected > critical > most saturated); losers are hidden or compacted.
  const layout = (() => {
    const markers: Rect[] = nodeGroups.map((g) => {
      const p = toScreen(g);
      const r = g.members.length > 1 ? 22 : nodeRadius(g.members[0]) + 2;
      return { x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 };
    });
    const candidates: LabelCandidate[] = [];
    const priority = (n: IntersectionNode) =>
      (n.id === selectedId ? 1000 : 0) + (n.isBottleneck ? 200 : 0) + n.saturationPct;
    const singles = nodeGroups.filter((g) => g.members.length === 1).map((g) => g.members[0]);
    for (const node of singles.filter(wantsBadge).sort((a, b) => priority(b) - priority(a))) {
      const p = toScreen(node);
      const rect = { x: p.x - 46, y: p.y + nodeRadius(node) + 4, w: 92, h: 18 };
      candidates.push({ id: `node:${node.id}`, rect, force: node.id === selectedId });
    }
    const panelRank = (pn: DynamicMessagePanel) => (pn.id === selectedPanelId ? 1000 : 0) + pn.diversionPct;
    for (const panel of [...visiblePanels].sort((a, b) => panelRank(b) - panelRank(a))) {
      const p = toScreen(panel);
      const rect = { x: p.x - 35, y: p.y - 12, w: 70, h: 23 };
      candidates.push({ id: `panel:${panel.id}`, rect, force: panel.id === selectedPanelId });
    }
    if (showCorridors) {
      for (const seg of [...visibleSegments].sort((a, b) => b.currentLoadPct - a.currentLoadPct)) {
        if (seg.scope === 'urban' && k < K_LABELS) continue;
        const mid = toScreen(seg.path[Math.floor(seg.path.length / 2)]);
        candidates.push({ id: `seg:${seg.id}`, rect: { x: mid.x - 25, y: mid.y - 9, w: 50, h: 17 } });
      }
    }
    // FEAT-009 R5: vessel and beacon markers reserve space; their labels come after the road ones.
    const sea = maritimeLabelCandidates(seaLayer, toScreen);
    const kept = placeLabels([...markers, ...sea.markers], [...candidates, ...sea.candidates]);
    const idsWith = (prefix: string) =>
      new Set([...kept].filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length)));
    return { badges: idsWith('node:'), fullPanels: idsWith('panel:'), pills: idsWith('seg:'), sea: kept };
  })();

  const islandD = `${pathD(MALLORCA_OUTLINE)} Z`;
  const ma20D = pathD(MA20_ARC);
  const roadWidth = Math.min(1, 0.45 + k / 40);
  const detailLabel =
    k < K_URBAN
      ? 'Vista insular · pulsa un grupo o haz doble clic para ampliar'
      : k < K_LABELS
        ? 'Vista metropolitana · acerca más para ver cada semáforo'
        : k < K_STREET_NAMES
          ? 'Vista urbana · fases y velocidades por corredor'
          : 'Vista de detalle · nombres de calle';

  return (
    <div className="vector-map-wrap">
      <div className="map-controls-floating">
        <button type="button" className="btn" aria-label="Acercar mapa" onClick={() => zoomAt(1.6)}>
          <Plus size={15} aria-hidden="true" />
        </button>
        <button type="button" className="btn" aria-label="Alejar mapa" onClick={() => zoomAt(1 / 1.6)}>
          <Minus size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn"
          aria-label="Centrar vista"
          onClick={() => setView(fitView(scope))}
        >
          <LocateFixed size={15} aria-hidden="true" />
        </button>
      </div>
      <div className="map-zoom-hint">
        {detailLabel} · ×{k < 10 ? k.toFixed(1) : Math.round(k)}
      </div>

      <svg
        ref={svgRef}
        className="vector-map-svg"
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        role="application"
        tabIndex={0}
        aria-label="Mapa de tráfico de Mallorca y Palma. Rueda o + / - para zoom, flechas para desplazar."
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleMapKeyDown}
      >
        <defs>
          <pattern id="palma-grid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M 40 0 L 0 0 0 40" fill="none" stroke="rgba(148, 163, 184, 0.06)" strokeWidth="1" />
          </pattern>
          <linearGradient id="island-land" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#121d31" />
            <stop offset="100%" stopColor="#0c1524" />
          </linearGradient>
        </defs>

        <rect width={VIEW_W} height={VIEW_H} fill="#051324" />
        <rect width={VIEW_W} height={VIEW_H} fill="url(#palma-grid)" />

        <path
          d={islandD}
          fill="url(#island-land)"
          stroke="rgba(56, 189, 248, 0.38)"
          strokeWidth="2"
          strokeLinejoin="round"
        />

        {showUrban && (
          <path
            d={ma20D}
            fill="none"
            stroke="rgba(148, 163, 184, 0.16)"
            strokeWidth={Math.min(14, 2 + k / 3)}
            strokeLinecap="round"
          />
        )}

        {PLACE_LABELS.filter((l) => k >= l.minK && k < l.maxK).map((l) => {
          const p = toScreen(l.at);
          return (
            <text
              key={l.text}
              x={p.x}
              y={p.y}
              textAnchor="middle"
              fill={l.tone === 'sea' ? 'rgba(125, 211, 252, 0.42)' : 'rgba(148, 163, 184, 0.45)'}
              fontSize={l.text === l.text.toUpperCase() ? 12 : 11}
              fontWeight={l.text === l.text.toUpperCase() ? 700 : 500}
              letterSpacing={l.text === l.text.toUpperCase() ? 3 : 0}
              pointerEvents="none"
            >
              {l.text}
            </text>
          );
        })}

        <MaritimeSvgLayer layer={seaLayer} toScreen={toScreen} keptLabels={layout.sea} />

        {/* Corridors: schematic geometry (Google-snapped geometry is shown only on the Google map, R12) */}
        {showCorridors &&
          visibleSegments.map((seg) => {
            const d = pathD(seg.path);
            const isDiverted = activeDivertedSegments.has(seg.id);
            const restricted = seg.googleRestricted;
            const color = isDiverted ? '#22d3ee' : restricted ? GOOGLE_RESTRICTED_COLOR : loadColor(seg.currentLoadPct);
            const speedSec = restricted ? 2 : Math.max(0.5, Math.min(3.2, 65 / Math.max(12, seg.avgSpeedKmh)));
            const isUrban = seg.scope === 'urban';
            const w = (isUrban ? 3 : 3.5) * roadWidth * (k >= K_LABELS ? 1.4 : 1);
            const showPill = layout.pills.has(seg.id);
            const mid = toScreen(seg.path[Math.floor(seg.path.length / 2)]);
            const first = toScreen(seg.path[0]);
            const last = toScreen(seg.path[seg.path.length - 1]);
            const labelPath = last.x < first.x ? pathD([...seg.path].reverse()) : d;

            return (
              <g key={seg.id}>
                <title>
                  {restricted
                    ? `${seg.name} · datos en vivo de Google: consúltalos en el mapa de Google`
                    : `${seg.name} · carga ${seg.currentLoadPct}% · ${seg.avgSpeedKmh} km/h`}
                  {!restricted && linkAttribution(seg) ? ` · ${linkAttribution(seg)}` : ''}
                </title>
                <path
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeOpacity={isDiverted ? 0.42 : 0.24}
                  strokeWidth={w * 2.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeWidth={w}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={d}
                  fill="none"
                  stroke="#f8fafc"
                  strokeOpacity={isDiverted ? 0.92 : 0.6}
                  strokeWidth={Math.max(1, w * 0.5)}
                  strokeLinecap="round"
                  className="flow-dash"
                  style={{ animationDuration: `${speedSec}s` }}
                />
                {k >= K_STREET_NAMES && isUrban && (
                  <>
                    <path id={`street-${seg.id}`} d={labelPath} fill="none" stroke="none" />
                    <text
                      fontSize="10"
                      fill="#cbd5e1"
                      stroke="#080e1a"
                      strokeWidth="3"
                      paintOrder="stroke"
                      dy={-w * 1.6}
                      pointerEvents="none"
                    >
                      <textPath href={`#street-${seg.id}`} startOffset="50%" textAnchor="middle">
                        {streetLabel(seg.name)}
                      </textPath>
                    </text>
                  </>
                )}
                {showPill && !restricted && (
                  <g transform={`translate(${mid.x}, ${mid.y})`} pointerEvents="none">
                    <rect
                      x="-24"
                      y="-9"
                      width="48"
                      height="16"
                      rx="4"
                      fill="rgba(8, 13, 23, 0.88)"
                      stroke={color}
                      strokeWidth="1"
                    />
                    <text
                      x="0"
                      y="2.5"
                      textAnchor="middle"
                      fill="#e2e8f0"
                      fontSize="9"
                      fontFamily="monospace"
                      fontWeight="700"
                    >
                      {seg.highwayCode ? `${seg.highwayCode} ` : ''}
                      {seg.avgSpeedKmh}k
                    </text>
                  </g>
                )}
              </g>
            );
          })}

        {/* Selected routes (FEAT-004 R14) */}
        <RouteOverlaySvg lines={routeOverlay} toPoint={toScreen} />

        {/* Signals, gateways and clusters */}
        {nodeGroups.map((group) => {
          const p = toScreen(group);
          if (group.members.length > 1) {
            const worst = Math.max(...group.members.map((m) => m.saturationPct));
            const critical = group.members.filter((m) => m.isBottleneck).length;
            const r = 15 + Math.min(9, group.members.length);
            const containsSelected = group.members.some((m) => m.id === selectedId);
            return (
              <g
                key={group.id}
                data-interactive="cluster"
                transform={`translate(${p.x}, ${p.y})`}
                role="button"
                tabIndex={0}
                aria-label={`${group.members.length} semáforos de Palma, ${critical} críticos. Ampliar.`}
                onClick={() => zoomToPoints(group.members, K_URBAN + 1)}
                onKeyDown={(e) => handleKeyActivate(e, () => zoomToPoints(group.members, K_URBAN + 1))}
                onKeyUp={(e) => handleKeyUpActivate(e, () => zoomToPoints(group.members, K_URBAN + 1))}
                style={{ cursor: 'zoom-in' }}
              >
                <circle r={r + 6} fill={loadColor(worst)} opacity="0.18" />
                <circle
                  r={r}
                  fill="#0b1322"
                  stroke={containsSelected ? '#22d3ee' : loadColor(worst)}
                  strokeWidth="3"
                />
                <text x="0" y="1" textAnchor="middle" fill="#f8fafc" fontSize="13" fontWeight="800">
                  {group.members.length}
                </text>
                <text x="0" y="12" textAnchor="middle" fill="#fca5a5" fontSize="8" fontWeight="700">
                  {critical > 0 ? `${critical} crít.` : 'OK'}
                </text>
              </g>
            );
          }

          const node = group.members[0];
          const selected = node.id === selectedId;
          const sigColor = signalHex(node.signalColor);
          const isGateway = node.kind === 'island-gateway';
          const detailed = isDetailed(node);
          const radius = nodeRadius(node);
          const showBadge = layout.badges.has(node.id);

          return (
            <g
              key={node.id}
              data-interactive="node"
              transform={`translate(${p.x}, ${p.y})`}
              role="button"
              tabIndex={0}
              aria-label={`${node.code} ${node.name}, saturación ${node.saturationPct}%`}
              onClick={() => onSelectIntersection(node.id)}
              onDoubleClick={() => zoomToPoints([node], Math.max(k, K_STREET_NAMES))}
              onKeyDown={(e) => handleKeyActivate(e, () => onSelectIntersection(node.id))}
              onKeyUp={(e) => handleKeyUpActivate(e, () => onSelectIntersection(node.id))}
              style={{ cursor: 'pointer' }}
            >
              <title>
                {node.code} {node.name} · {node.district} · espera {node.avgWaitSeconds}s
              </title>
              {node.isBottleneck && (
                <circle r={radius + 6} fill="none" stroke="#ef4444" strokeWidth="2" className="bottleneck-pulse" />
              )}
              {selected && (
                <circle r={radius + 8} fill="none" stroke="#22d3ee" strokeWidth="2.2" strokeDasharray="4 3" />
              )}
              {predictedBottlenecks?.has(node.id) && (
                <circle
                  r={radius + 11}
                  fill="none"
                  stroke="#a78bfa"
                  strokeWidth="1.8"
                  strokeDasharray="2 3"
                  data-testid="forecast-marker"
                >
                  <title>Coll d’ampolla previst en +{predictedBottlenecks.get(node.id)} min</title>
                </circle>
              )}
              {isGateway ? (
                <rect
                  x={-radius}
                  y={-radius}
                  width={radius * 2}
                  height={radius * 2}
                  rx="4"
                  transform="rotate(45)"
                  fill="#0b1322"
                  stroke={sigColor}
                  strokeWidth="3"
                />
              ) : (
                <circle r={radius} fill="#0b1322" stroke={sigColor} strokeWidth={detailed ? 3.2 : 2.6} />
              )}
              {detailed && (
                <text
                  x="0"
                  y="3.5"
                  textAnchor="middle"
                  fill="#f8fafc"
                  fontSize={isGateway ? '9' : '10'}
                  fontFamily="monospace"
                  fontWeight="700"
                >
                  {node.remainingSeconds}s
                </text>
              )}
              {showBadge && (
                <g transform={`translate(0, ${radius + 13})`}>
                  <rect
                    x="-46"
                    y="-8.5"
                    width="92"
                    height="17"
                    rx="4"
                    fill={selected ? '#0e7490' : 'rgba(15, 23, 42, 0.94)'}
                    stroke={node.isBottleneck ? 'rgba(239, 68, 68, 0.75)' : 'rgba(148, 163, 184, 0.32)'}
                    strokeWidth="1"
                  />
                  <text x="0" y="3" textAnchor="middle" fill="#f1f5f9" fontSize="9.5" fontWeight="700">
                    {node.code} · {node.saturationPct}%
                  </text>
                </g>
              )}
              {k >= K_STREET_NAMES && !isGateway && (
                <text
                  x="0"
                  y={radius + 36}
                  textAnchor="middle"
                  fill="#94a3b8"
                  fontSize="9.5"
                  stroke="#080e1a"
                  strokeWidth="3"
                  paintOrder="stroke"
                >
                  {node.name}
                </text>
              )}
            </g>
          );
        })}

        {/* Dynamic Message Panels (PMV) */}
        {visiblePanels.map((panel) => {
          const p = toScreen(panel);
          const active = panel.diversionPct > 0;
          const selected = panel.id === selectedPanelId;
          const compact = !layout.fullPanels.has(panel.id);
          return (
            <g
              key={panel.id}
              data-interactive="panel"
              transform={`translate(${p.x}, ${p.y})`}
              role="button"
              tabIndex={0}
              aria-label={`${panel.code} ${panel.name}, desvío actual ${panel.diversionPct}%`}
              onClick={() => onSelectPanel(panel.id)}
              onKeyDown={(e) => handleKeyActivate(e, () => onSelectPanel(panel.id))}
              onKeyUp={(e) => handleKeyUpActivate(e, () => onSelectPanel(panel.id))}
              style={{ cursor: 'pointer' }}
            >
              <title>
                {panel.code} {panel.name} — {panel.activeMessage}
              </title>
              {compact ? (
                <rect
                  x="-5"
                  y="-5"
                  width="10"
                  height="10"
                  rx="2"
                  fill={active ? '#f59e0b' : '#05070b'}
                  stroke={active ? '#fbbf24' : '#94a3b8'}
                  strokeWidth="1.5"
                />
              ) : (
                <rect
                  x="-34"
                  y="-11"
                  width="68"
                  height="21"
                  rx="4"
                  fill="#05070b"
                  stroke={selected ? '#22d3ee' : active ? '#f59e0b' : '#64748b'}
                  strokeWidth={selected ? 2.5 : 1.8}
                />
              )}
              {!compact && (
              <text
                x="0"
                y="3"
                textAnchor="middle"
                fill={active ? '#fbbf24' : '#94a3b8'}
                fontSize="9.5"
                fontFamily="monospace"
                fontWeight="700"
              >
                {panel.code} {active ? `↳${panel.diversionPct}%` : '0%'}
              </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
