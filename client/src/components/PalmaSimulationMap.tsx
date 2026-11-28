import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, WheelEvent } from 'react';
import { LocateFixed, Minus, Plus } from 'lucide-react';
import type { CorridorSegment, IntersectionNode, LatLng } from '../../../shared/types';

interface PalmaSimulationMapProps {
  intersections: IntersectionNode[];
  segments: CorridorSegment[];
  selectedId: string;
  onSelectIntersection: (id: string) => void;
  showCorridors: boolean;
}

const VIEW_W = 1000;
const VIEW_H = 680;

// Palma de Mallorca bounding box
const MIN_LAT = 39.546;
const MAX_LAT = 39.598;
const MIN_LNG = 2.616;
const MAX_LNG = 2.678;

function project({ lat, lng }: LatLng): { x: number; y: number } {
  const x = ((lng - MIN_LNG) / (MAX_LNG - MIN_LNG)) * VIEW_W;
  const y = ((MAX_LAT - lat) / (MAX_LAT - MIN_LAT)) * VIEW_H;
  return { x, y };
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

// Coastline polygon of Badia de Palma (south-west to south-east)
const BAY_COASTLINE: LatLng[] = [
  { lat: 39.546, lng: 2.616 },
  { lat: 39.5498, lng: 2.6225 },
  { lat: 39.5535, lng: 2.6258 },
  { lat: 39.5588, lng: 2.629 },
  { lat: 39.5648, lng: 2.6338 },
  { lat: 39.5675, lng: 2.6395 },
  { lat: 39.565, lng: 2.6465 },
  { lat: 39.5644, lng: 2.6538 },
  { lat: 39.5612, lng: 2.6608 },
  { lat: 39.5565, lng: 2.6685 },
  { lat: 39.5515, lng: 2.678 },
  { lat: 39.546, lng: 2.678 },
];

// Ma-20 Via de Cintura decorative outer ring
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

export function PalmaSimulationMap({
  intersections,
  segments,
  selectedId,
  onSelectIntersection,
  showCorridors,
}: PalmaSimulationMapProps) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const bayPoints = useMemo(
    () =>
      BAY_COASTLINE.map((pt) => {
        const p = project(pt);
        return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      }).join(' '),
    []
  );

  const ma20Path = useMemo(
    () =>
      MA20_ARC.map((pt, idx) => {
        const p = project(pt);
        return `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
      }).join(' '),
    []
  );

  const cathedral = useMemo(() => project({ lat: 39.5675, lng: 2.6482 }), []);
  const bellver = useMemo(() => project({ lat: 39.5638, lng: 2.6194 }), []);
  const ma19Label = useMemo(() => project({ lat: 39.5628, lng: 2.6655 }), []);

  function handlePointerDown(e: PointerEvent<SVGSVGElement>) {
    if ((e.target as Element).closest('[data-node-id]')) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: PointerEvent<SVGSVGElement>) {
    if (!dragRef.current.active) return;
    setPan({
      x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
      y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
    });
  }

  function handlePointerUp(e: PointerEvent<SVGSVGElement>) {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
  }

  function handleWheel(e: WheelEvent<SVGSVGElement>) {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.12 : 0.12;
    setZoom((z) => Math.max(0.85, Math.min(2.4, Number((z + delta).toFixed(2)))));
  }

  function handleNodeKeyDown(e: KeyboardEvent<SVGGElement>, id: string) {
    if (e.key === 'Enter') {
      onSelectIntersection(id);
    } else if (e.key === ' ') {
      e.preventDefault();
    }
  }

  function handleNodeKeyUp(e: KeyboardEvent<SVGGElement>, id: string) {
    if (e.key === ' ') {
      onSelectIntersection(id);
    }
  }

  const transform = `translate(${VIEW_W / 2 + pan.x}, ${VIEW_H / 2 + pan.y}) scale(${zoom}) translate(${-VIEW_W / 2}, ${-VIEW_H / 2})`;

  return (
    <div className="vector-map-wrap">
      <div className="map-controls-floating">
        <button
          type="button"
          className="btn"
          aria-label="Acercar mapa"
          onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.2).toFixed(2))))}
        >
          <Plus size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn"
          aria-label="Alejar mapa"
          onClick={() => setZoom((z) => Math.max(0.85, Number((z - 0.2).toFixed(2))))}
        >
          <Minus size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn"
          aria-label="Restablecer vista de Palma"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
        >
          <LocateFixed size={15} aria-hidden="true" />
        </button>
      </div>

      <svg
        className="vector-map-svg"
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        role="img"
        aria-label="Mapa interactivo de tráfico y semáforos de Palma de Mallorca"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
      >
        <defs>
          <pattern id="palma-grid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path
              d="M 40 0 L 0 0 0 40"
              fill="none"
              stroke="rgba(148, 163, 184, 0.06)"
              strokeWidth="1"
            />
          </pattern>
          <linearGradient id="bay-water" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0b243b" />
            <stop offset="100%" stopColor="#061424" />
          </linearGradient>
        </defs>

        <rect width={VIEW_W} height={VIEW_H} fill="#080e1a" />
        <rect width={VIEW_W} height={VIEW_H} fill="url(#palma-grid)" />

        <g transform={transform}>
          {/* Badia de Palma water */}
          <polygon points={bayPoints} fill="url(#bay-water)" />
          <polyline
            points={bayPoints}
            fill="none"
            stroke="rgba(56, 189, 248, 0.32)"
            strokeWidth="2"
          />

          <text
            x={540}
            y={640}
            fill="rgba(125, 211, 252, 0.42)"
            fontSize="15"
            fontWeight="700"
            letterSpacing="6"
          >
            BADIA DE PALMA
          </text>

          {/* Via de Cintura Ma-20 reference ring */}
          <path
            d={ma20Path}
            fill="none"
            stroke="rgba(148, 163, 184, 0.2)"
            strokeWidth="8"
            strokeLinecap="round"
          />
          <text
            x={305}
            y={128}
            fill="rgba(148, 163, 184, 0.55)"
            fontSize="11"
            fontWeight="600"
          >
            Ma-20 VIA DE CINTURA
          </text>

          {/* Landmarks */}
          <g opacity="0.72">
            <circle cx={cathedral.x} cy={cathedral.y} r="4" fill="#38bdf8" />
            <text x={cathedral.x + 8} y={cathedral.y + 4} fill="#94a3b8" fontSize="11">
              La Seu / Parc de la Mar
            </text>
            <circle cx={bellver.x} cy={bellver.y} r="3.5" fill="#64748b" />
            <text x={bellver.x + 8} y={bellver.y + 4} fill="#64748b" fontSize="10.5">
              Castell de Bellver
            </text>
            <text x={ma19Label.x} y={ma19Label.y} fill="#64748b" fontSize="10.5">
              Ma-19 Aeroport →
            </text>
          </g>

          {/* Road Corridor Segments */}
          {showCorridors &&
            segments.map((seg) => {
              const d = seg.path
                .map((pt, idx) => {
                  const p = project(pt);
                  return `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
                })
                .join(' ');
              const color = loadColor(seg.currentLoadPct);
              const speedSec = Math.max(0.55, Math.min(3.2, 55 / Math.max(12, seg.avgSpeedKmh)));
              const midPt = project(seg.path[Math.floor(seg.path.length / 2)]);

              return (
                <g key={seg.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeOpacity="0.28"
                    strokeWidth="10"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d={d}
                    fill="none"
                    stroke="#f8fafc"
                    strokeOpacity="0.75"
                    strokeWidth="2"
                    strokeLinecap="round"
                    className="flow-dash"
                    style={{ animationDuration: `${speedSec}s` }}
                  />
                  <g transform={`translate(${midPt.x}, ${midPt.y})`}>
                    <rect
                      x="-22"
                      y="-10"
                      width="44"
                      height="18"
                      rx="4"
                      fill="rgba(8, 13, 23, 0.88)"
                      stroke={color}
                      strokeWidth="1"
                    />
                    <text
                      x="0"
                      y="3"
                      textAnchor="middle"
                      fill="#e2e8f0"
                      fontSize="9.5"
                      fontFamily="monospace"
                      fontWeight="700"
                    >
                      {seg.avgSpeedKmh}km/h
                    </text>
                  </g>
                </g>
              );
            })}

          {/* Intersection Traffic Light Nodes */}
          {intersections.map((node) => {
            const p = project(node);
            const selected = node.id === selectedId;
            const sigColor = signalHex(node.signalColor);

            return (
              <g
                key={node.id}
                data-node-id={node.id}
                transform={`translate(${p.x}, ${p.y})`}
                role="button"
                tabIndex={0}
                aria-label={`${node.code} ${node.name}, saturación ${node.saturationPct}%, cola ${node.totalQueue} vehículos`}
                onClick={() => onSelectIntersection(node.id)}
                onKeyDown={(e) => handleNodeKeyDown(e, node.id)}
                onKeyUp={(e) => handleNodeKeyUp(e, node.id)}
                style={{ cursor: 'pointer' }}
              >
                {node.isBottleneck && (
                  <circle
                    r="24"
                    fill="none"
                    stroke="#ef4444"
                    strokeWidth="2.5"
                    className="bottleneck-pulse"
                  />
                )}

                {selected && (
                  <circle
                    r="26"
                    fill="none"
                    stroke="#22d3ee"
                    strokeWidth="2.5"
                    strokeDasharray="4 3"
                  />
                )}

                <circle
                  r="17"
                  fill="#0b1322"
                  stroke={sigColor}
                  strokeWidth="3.5"
                />

                <text
                  x="0"
                  y="4"
                  textAnchor="middle"
                  fill="#f8fafc"
                  fontSize="11"
                  fontFamily="monospace"
                  fontWeight="700"
                >
                  {node.remainingSeconds}s
                </text>

                {/* Label pill below node */}
                <g transform="translate(0, 28)">
                  <rect
                    x="-54"
                    y="-10"
                    width="108"
                    height="20"
                    rx="5"
                    fill={selected ? '#0e7490' : 'rgba(15, 23, 42, 0.94)'}
                    stroke={
                      node.isBottleneck
                        ? 'rgba(239, 68, 68, 0.75)'
                        : 'rgba(148, 163, 184, 0.32)'
                    }
                    strokeWidth="1"
                  />
                  <text
                    x="0"
                    y="3.5"
                    textAnchor="middle"
                    fill="#f1f5f9"
                    fontSize="10"
                    fontWeight="700"
                  >
                    {node.code} · {node.totalQueue}v ({node.saturationPct}%)
                  </text>
                </g>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
